import { describe, expect, it, vi } from "vitest";
import { runSearch } from "../src/run.ts";
import { openSeenStore } from "../src/store/seen.ts";
import { loadKeywords } from "../src/keywords/loadKeywords.ts";
import type { Coverage } from "../src/pipeline/types.ts";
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

const sourceOf = (jobs: RawJob[]) => ({ id: "s", company: "Anthropic", fetch: async () => jobs });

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
});
