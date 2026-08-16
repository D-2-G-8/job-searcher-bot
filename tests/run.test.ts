import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runSearch } from "../src/run.ts";
import { openSeenStore } from "../src/store/seen.ts";
import { appendRunLog } from "../src/store/runLog.ts";
import { inventoryFingerprint, loadKeywords } from "../src/keywords/loadKeywords.ts";
import type { Coverage, RunLogEntry } from "../src/pipeline/types.ts";
import type { Profile } from "../src/profile/types.ts";
import type { RawJob } from "../src/sources/types.ts";

const inventory = loadKeywords(`
clusters:
  - name: core
    keywords: [Kafka, PostgreSQL, Node.js, React, TypeScript]
aliases: {}
`);

const profile = {
  bullets: [],
  target: "t",
  stopWords: [],
  excludedDepartments: ["Finance"],
  excludedRoles: [],
  excludedRolesStrict: [],
  screenFloor: 3,
  thresholds: { apply: 95, close: 80 },
  topN: 10,
  maxJudge: 30,
} as unknown as Profile;

function raw(id: string, over: Partial<RawJob> = {}): RawJob {
  return {
    id,
    title: `Role ${id}`,
    location: "San Francisco, CA",
    url: `https://example.com/${id}`,
    contentHtml: "<p>We use Kafka, PostgreSQL, Node.js, React and TypeScript.</p>",
    departments: ["Engineering"],
    updatedAt: "2026-08-01T00:00:00Z",
    ...over,
  };
}

const sourceOf = (jobs: RawJob[]) => ({
  id: "s",
  company: "Anthropic",
  escapeDepth: 2 as const,
  fetch: async () => jobs,
});

function coverage(percent: number, missing: string[] = []): Coverage {
  return { required: ["x"], matched: [], missing, percent };
}

const deps = (over: Record<string, unknown> = {}) => ({
  sources: [sourceOf([raw("1"), raw("2")])],
  profile,
  inventory,
  store: openSeenStore(":memory:"),
  client: { messages: { parse: vi.fn() } } as any,
  screenFloor: 1,
  scoreFn: async () => coverage(96),
  ...over,
});

const opts = { includeSeen: false, onStage: () => {} };

describe("runSearch", () => {
  it("returns ranked matches and a summary accounting for every stage", async () => {
    const { sent, summary } = await runSearch(deps() as any, opts);
    expect(sent.map((s) => s.job.id)).toEqual(["s:1", "s:2"]);
    expect(summary.fetched).toBe(2);
    expect(summary.filtered).toBe(2);
    expect(summary.judged).toBe(2);
    expect(summary.unscored).toBe(0);
    expect(summary.screened).toBe(2);
    expect(summary.droppedForBudget).toBe(0);
    expect(summary.modelErrors).toEqual([]);
  });

  it("counts a posting whose scoring returned null as unscored, not as zero", async () => {
    const { sent, summary } = await runSearch(
      deps({ scoreFn: async () => null }) as any,
      opts,
    );
    expect(sent).toHaveLength(0);
    expect(summary.unscored).toBe(2);
    expect(summary.below).toBe(0);
  });

  it("skips postings already recorded as sent", async () => {
    const d = deps() as any;
    d.store.markSent([{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" }]);
    const { sent, summary } = await runSearch(d, opts);
    expect(sent.map((s) => s.job.id)).toEqual(["s:2"]);
    expect(summary.alreadySent).toBe(1);
  });

  it("ignores the seen store when includeSeen is set", async () => {
    const d = deps() as any;
    d.store.markSent([{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" }]);
    expect((await runSearch(d, { ...opts, includeSeen: true })).sent).toHaveLength(2);
  });

  it("does NOT mark anything as sent — delivery is the caller's job", async () => {
    const d = deps() as any;
    await runSearch(d, opts);
    expect(d.store.count()).toBe(0);
  });

  it("continues with the remaining sources when one fails, and names it", async () => {
    const failing = {
      id: "broken",
      company: "Broken",
      fetch: async () => {
        throw new Error("503 Service Unavailable");
      },
    };
    const d = deps({ sources: [failing, sourceOf([raw("1")])] }) as any;
    const { sent, summary } = await runSearch(d, opts);
    expect(sent).toHaveLength(1);
    expect(summary.sourceErrors[0]).toContain("broken");
  });

  it("drops an excluded department before any model call", async () => {
    const scoreFn = vi.fn(async () => coverage(96));
    const d = deps({
      sources: [sourceOf([raw("1", { departments: ["Finance"] })])],
      scoreFn,
    }) as any;
    const { summary } = await runSearch(d, opts);
    expect(summary.filtered).toBe(0);
    expect(scoreFn).not.toHaveBeenCalled();
  });

  it("counts and names postings the role filter dropped, before any model call (D-17, D-20)", async () => {
    const scoreFn = vi.fn(async () => coverage(96));
    const d = deps({
      sources: [
        sourceOf([raw("1", { title: "Account Executive, Startups" }), raw("2")]),
      ],
      profile: { ...profile, excludedRoles: ["account executive"] },
      scoreFn,
    }) as any;
    const { summary } = await runSearch(d, opts);
    expect(summary.filtered).toBe(1);
    expect(summary.droppedForRole).toBe(1);
    expect(summary.droppedRoleTitles).toEqual(["Account Executive, Startups"]);
    expect(scoreFn).toHaveBeenCalledTimes(1);
  });

  it("caps droppedRoleTitles at ten even when the role filter drops more", async () => {
    const many = Array.from({ length: 15 }, (_, i) =>
      raw(String(i), { title: `Account Executive ${i}` }),
    );
    const d = deps({
      sources: [sourceOf(many)],
      profile: { ...profile, excludedRoles: ["account executive"] },
    }) as any;
    const { summary } = await runSearch(d, opts);
    expect(summary.droppedForRole).toBe(15);
    expect(summary.droppedRoleTitles).toHaveLength(10);
  });

  it("falls back to the profile's screenFloor when no override is passed, and the hardcoded default is gone", async () => {
    const scoreFn = vi.fn(async () => coverage(96));
    // The default stub fixtures hit all 5 keywords per posting; a floor above
    // 5 must therefore screen everything out even though screening at 1 (the
    // deps override used everywhere else in this file) would pass them.
    const d = deps({
      screenFloor: undefined,
      profile: { ...profile, screenFloor: 6 },
      scoreFn,
    }) as any;
    const { summary } = await runSearch(d, opts);
    expect(summary.screened).toBe(0);
    expect(scoreFn).not.toHaveBeenCalled();
  });

  it("caps scoring at maxJudge", async () => {
    const scoreFn = vi.fn(async () => coverage(96));
    const many = Array.from({ length: 50 }, (_, i) => raw(String(i)));
    const d = deps({
      sources: [sourceOf(many)],
      profile: { ...profile, maxJudge: 5 },
      scoreFn,
    }) as any;
    await runSearch(d, opts);
    expect(scoreFn).toHaveBeenCalledTimes(5);
  });

  it("reports both how many passed the screen and how many were dropped for budget, rather than hiding the drop (spec Error handling)", async () => {
    const scoreFn = vi.fn(async () => coverage(96));
    const many = Array.from({ length: 50 }, (_, i) => raw(String(i)));
    const d = deps({
      sources: [sourceOf(many)],
      profile: { ...profile, maxJudge: 5 },
      scoreFn,
    }) as any;
    const { summary } = await runSearch(d, opts);
    // All 50 postings carry the same inventory-hit text and screenFloor is 1,
    // so every one of them passes the vocabulary screen before the budget cap
    // is applied.
    expect(summary.screened).toBe(50);
    expect(summary.droppedForBudget).toBe(45);
    expect(summary.judged).toBe(5);
  });

  it("names a failing model call's error in the summary instead of an anonymous unscored count", async () => {
    const d = deps({
      scoreFn: undefined,
      client: {
        messages: { parse: vi.fn().mockRejectedValue(new Error("401 invalid x-api-key")) },
      },
    }) as any;
    const { summary } = await runSearch(d, opts);
    expect(summary.unscored).toBe(2);
    expect(summary.modelErrors).toContain("extract: 401 invalid x-api-key");
  });

  it("deduplicates identical model failures across postings into one summary line", async () => {
    const d = deps({
      scoreFn: undefined,
      client: {
        messages: { parse: vi.fn().mockRejectedValue(new Error("429 rate limited")) },
      },
    }) as any;
    const { summary } = await runSearch(d, opts);
    expect(summary.modelErrors).toEqual(["extract: 429 rate limited"]);
  });

  it("returns every scored posting via `scored`, even when nothing clears the band (Task 23)", async () => {
    // The owner's actual case today: 30 postings scored, none sent, and
    // before this task everything but the counts was discarded.
    const many = Array.from({ length: 30 }, (_, i) => raw(String(i)));
    const d = deps({
      sources: [sourceOf(many)],
      profile: { ...profile, maxJudge: 30 },
      scoreFn: async () => coverage(10, ["Rust"]),
    }) as any;
    const { sent, scored } = await runSearch(d, opts);
    expect(sent).toHaveLength(0);
    expect(scored).toHaveLength(30);
    expect(scored.every((s: any) => s.band === "below")).toBe(true);
  });

  it("keeps `scored` covering postings dropped from `sent` by topN, not only the below-band ones (Task 23)", async () => {
    const d = deps({
      profile: { ...profile, topN: 1 },
      scoreFn: async () => coverage(96),
    }) as any;
    const { sent, scored } = await runSearch(d, opts);
    expect(sent).toHaveLength(1);
    expect(scored).toHaveLength(2);
  });

  it("aggregates gaps across every scored posting, including ones below the bar", async () => {
    const d = deps({ scoreFn: async () => coverage(10, ["Rust", "Go"]) }) as any;
    const { sent, gaps } = await runSearch(d, opts);
    expect(sent).toHaveLength(0);
    expect(gaps).toEqual([
      { keyword: "Rust", postings: 2 },
      { keyword: "Go", postings: 2 },
    ]);
  });

  it("emits a stage label for each phase", async () => {
    const labels: string[] = [];
    await runSearch(deps() as any, { includeSeen: false, onStage: (l) => labels.push(l) });
    expect(labels.length).toBeGreaterThanOrEqual(3);
  });

  it("skips postings already scored against the same inventory", async () => {
    const d = deps() as any;
    const fp = inventoryFingerprint(inventory);
    d.store.markScored([{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" }], fp);
    const { summary } = await runSearch(d, opts);
    expect(summary.alreadyScored).toBe(1);
    expect(summary.judged).toBe(1);
  });

  it("marks a below-band posting as scored so the next run moves past it", async () => {
    const d = deps({ scoreFn: async () => coverage(10, ["Rust"]) }) as any;
    await runSearch(d, opts);
    expect(d.store.scoredCount()).toBe(2);
  });

  it("does NOT mark a posting whose scoring returned null", async () => {
    const d = deps({ scoreFn: async () => null }) as any;
    await runSearch(d, opts);
    expect(d.store.scoredCount()).toBe(0);
  });

  it("re-opens every posting when the inventory fingerprint changes", async () => {
    const d = deps() as any;
    await runSearch(d, opts);
    expect(d.store.scoredCount()).toBe(2);

    const biggerInventory = loadKeywords(`
clusters:
  - name: core
    keywords: [Kafka, PostgreSQL, Node.js, React, TypeScript, Rust]
aliases: {}
`);
    const { summary } = await runSearch({ ...d, inventory: biggerInventory }, opts);
    expect(summary.alreadyScored).toBe(0);
  });

  it("/search all ignores both the sent and the scored record", async () => {
    const d = deps() as any;
    d.store.markSent([{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" }]);
    const fp = inventoryFingerprint(inventory);
    d.store.markScored([{ id: "s:2", updatedAt: "2026-08-01T00:00:00Z" }], fp);
    const { sent, summary } = await runSearch(d, { ...opts, includeSeen: true });
    expect(sent.map((s) => s.job.id)).toEqual(["s:1", "s:2"]);
    expect(summary.alreadyScored).toBe(0);
  });

  it("accumulates usage recorded by scoreFn (via the meter it is passed) into the summary's usage totals", async () => {
    const scoreFn = async (
      _c: unknown,
      _j: unknown,
      _i: unknown,
      _r: unknown,
      meter: { record: (model: string, usage: unknown) => void } | undefined,
    ) => {
      meter?.record("claude-opus-5", { input_tokens: 1000, output_tokens: 100 });
      return coverage(96);
    };
    const d = deps({ scoreFn }) as any;
    const { summary } = await runSearch(d, opts);

    // Two candidates, one scoreFn call each.
    expect(summary.usage.calls).toBe(2);
    expect(summary.usage.callsWithoutUsage).toBe(0);
    expect(summary.usage.inputTokens).toBe(2000);
    expect(summary.usage.outputTokens).toBe(200);
    expect(summary.usage.costUsd).toBeCloseTo((2000 * 5 + 200 * 25) / 1_000_000, 6);
  });

  it("starts every run's usage totals at zero when scoreFn records nothing (e.g. the default no-arg stub)", async () => {
    const { summary } = await runSearch(deps() as any, opts);
    expect(summary.usage).toEqual({
      calls: 0,
      callsWithoutUsage: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
    });
  });

  it("puts the running usage total in the per-posting progress label, not just the final summary", async () => {
    const scoreFn = async (
      _c: unknown,
      _j: unknown,
      _i: unknown,
      _r: unknown,
      meter: { record: (model: string, usage: unknown) => void } | undefined,
    ) => {
      meter?.record("claude-opus-5", { input_tokens: 500, output_tokens: 0 });
      return coverage(96);
    };
    const labels: string[] = [];
    await runSearch(deps({ scoreFn }) as any, { includeSeen: false, onStage: (l) => labels.push(l) });

    const progressLabels = labels.filter((l) => l.startsWith("Scoring postings…"));
    expect(progressLabels).toHaveLength(2);
    // By the time the second (last) posting is marked done, both scoreFn
    // calls have resolved, so the running total must include both postings'
    // usage — 1000 input tokens across the two 500-token calls.
    expect(progressLabels.at(-1)).toContain("1k in");
    expect(progressLabels.at(-1)).toMatch(/~\$\d+\.\d{2}/);
  });
});

describe("run persistence survives a restart (Task 23, Step 7)", () => {
  it("a stubbed run's file and database records both survive closing and reopening the store — the property the owner actually asked for", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "seen-")), "s.sqlite");
    const logDir = mkdtempSync(join(tmpdir(), "runlog-"));
    const store = openSeenStore(file);

    const d = deps({ store, scoreFn: async () => coverage(10, ["Rust", "Go"]) }) as any;
    const outcome = await runSearch(d, opts);

    // This mirrors exactly what bot.ts does: one RunLogEntry, handed to both
    // sinks, built from runSearch's own `scored` (every posting, not only
    // `sent`) — nothing here re-derives from a re-read of either sink.
    const entry: RunLogEntry = {
      startedAt: "2026-08-16T10:00:00Z",
      finishedAt: "2026-08-16T10:05:00Z",
      summary: outcome.summary,
      usage: outcome.summary.usage,
      gaps: outcome.gaps,
      results: outcome.scored.map((s) => ({
        jobId: s.job.id,
        title: s.job.title,
        company: s.job.company,
        url: s.job.url,
        location: s.job.location,
        band: s.band,
        coverage: s.coverage,
      })),
    };

    const path = appendRunLog(logDir, entry);
    store.recordRun({
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt,
      summary: entry.summary,
      usage: entry.usage,
      results: entry.results.map((r) => ({
        jobId: r.jobId,
        title: r.title,
        company: r.company,
        url: r.url,
        percent: r.coverage.percent,
        band: r.band,
        coverage: r.coverage,
      })),
    });
    store.saveGaps(outcome.gaps);
    store.close();

    // Restart: a fresh handle on the same file, as index.ts opens on boot.
    const reopened = openSeenStore(file);
    const persisted = reopened.lastRun();
    expect(persisted).not.toBeNull();
    expect(persisted!.results).toHaveLength(2);
    expect(reopened.loadGaps()).toEqual(outcome.gaps);
    reopened.close();

    // The JSONL file is the primary deliverable: it must parse and hold
    // every scored posting independent of the database entirely.
    const parsed = JSON.parse(readFileSync(path, "utf8").trim());
    expect(parsed.results).toHaveLength(2);
    expect(parsed.results.map((r: { jobId: string }) => r.jobId).sort()).toEqual(
      outcome.scored.map((s) => s.job.id).sort(),
    );
  });
});
