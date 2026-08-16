import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runFinish, type ExtractionsFile } from "../../scripts/finish-run.ts";
import type { CandidateRecord, CandidatesFile } from "../../scripts/candidates.ts";
import { formatRunReport } from "../../src/store/runReport.ts";
import { openSeenStore } from "../../src/store/seen.ts";
import { inventoryFingerprint, loadKeywords } from "../../src/keywords/loadKeywords.ts";
import type { Profile } from "../../src/profile/types.ts";

const inventory = loadKeywords(`
clusters:
  - name: core
    keywords: [Kafka, PostgreSQL, React]
aliases: {}
`);

const profile = {
  bullets: [],
  target: "t",
  stopWords: [],
  excludedDepartments: [],
  excludedRoles: [],
  excludedRolesStrict: [],
  screenFloor: 3,
  thresholds: { apply: 90, close: 50 },
  topN: 10,
  maxJudge: 30,
  language: "en",
} as unknown as Profile;

function candidate(over: Partial<CandidateRecord> = {}): CandidateRecord {
  return {
    jobId: "s:1",
    title: "Staff Software Engineer",
    company: "Anthropic",
    url: "https://example.com/1",
    location: "San Francisco, CA",
    text: "We need Kafka, PostgreSQL and Docker experience.",
    updatedAt: "2026-08-01T00:00:00Z",
    sourceId: "s",
    locationTags: ["usa"],
    language: "en",
    departments: [],
    ...over,
  };
}

function candidatesFile(over: Partial<CandidatesFile> = {}): CandidatesFile {
  return {
    startedAt: "2026-08-16T13:00:00.000Z",
    fingerprint: inventoryFingerprint(inventory),
    summaryCounts: {
      fetched: 5,
      kept: 4,
      screened: 2,
      droppedForRole: 1,
      droppedRoleTitles: ["Marketing Manager"],
      alreadyScored: 0,
      droppedForBudget: 0,
      sourceErrors: [],
    },
    candidates: [candidate(), candidate({ jobId: "s:2", title: "Backend Engineer" })],
    ...over,
  };
}

function extractionsFile(over: Partial<ExtractionsFile> = {}): ExtractionsFile {
  return {
    startedAt: "2026-08-16T13:00:00.000Z",
    // s:1 gets an extraction, including a hallucinated term ("Rust") the
    // posting text never mentions — proves the D-4a guard runs on this path.
    // s:2 gets none, at all — proves an unscored candidate is not silently
    // scored at 0%, and is not marked scored (so it is retried).
    extractions: { "s:1": ["Kafka", "PostgreSQL", "Docker", "Rust"] },
    ...over,
  };
}

function tmpLogDir(): string {
  return mkdtempSync(join(tmpdir(), "finish-run-"));
}

describe("runFinish", () => {
  it("applies the D-4a guard: a hallucinated term is dropped before coverage is computed", async () => {
    const store = openSeenStore(":memory:");
    const { entry } = await runFinish(
      { inventory, profile, store, logDir: tmpLogDir() },
      candidatesFile(),
      extractionsFile(),
    );
    const s1 = entry.results.find((r) => r.jobId === "s:1")!;
    // Rust never appeared in the posting text and must not survive into
    // `required` — the same guard extractRequirements applies, applied here.
    expect(s1.coverage.required).toEqual(["Kafka", "PostgreSQL", "Docker"]);
    expect(s1.coverage.required).not.toContain("Rust");
    store.close();
  });

  it("computes coverage, rank and gaps by calling the real src/ functions — Docker is missing from the inventory", async () => {
    const store = openSeenStore(":memory:");
    const { entry } = await runFinish(
      { inventory, profile, store, logDir: tmpLogDir() },
      candidatesFile(),
      extractionsFile(),
    );
    const s1 = entry.results.find((r) => r.jobId === "s:1")!;
    expect(s1.coverage.matched.map((m) => m.required)).toEqual(["Kafka", "PostgreSQL"]);
    expect(s1.coverage.missing).toEqual(["Docker"]);
    expect(s1.coverage.percent).toBe(67); // round(2/3 * 100)
    expect(s1.band).toBe("close"); // 50 <= 67 < 90
    expect(entry.gaps).toEqual([{ keyword: "Docker", postings: 1 }]);
  });

  it("counts a candidate with no extraction as unscored, not as zero coverage, and does not mark it scored", async () => {
    const store = openSeenStore(":memory:");
    const { entry, unscoredJobIds } = await runFinish(
      { inventory, profile, store, logDir: tmpLogDir() },
      candidatesFile(),
      extractionsFile(),
    );
    expect(unscoredJobIds).toEqual(["s:2"]);
    expect(entry.summary.judged).toBe(1);
    expect(entry.summary.unscored).toBe(1);
    expect(entry.results.map((r) => r.jobId)).toEqual(["s:1"]);

    // s:2 was never scored, so it must still be eligible next run.
    const fingerprint = inventoryFingerprint(inventory);
    const stillUnscored = store.filterUnscored(
      [{ id: "s:2", updatedAt: "2026-08-01T00:00:00Z" } as any],
      fingerprint,
    );
    expect(stillUnscored).toHaveLength(1);
  });

  it("marks the scored candidate so a later run does not re-score it (mirrors the bot's markScored)", async () => {
    const store = openSeenStore(":memory:");
    await runFinish(
      { inventory, profile, store, logDir: tmpLogDir() },
      candidatesFile(),
      extractionsFile(),
    );
    const fingerprint = inventoryFingerprint(inventory);
    const stillUnscored = store.filterUnscored(
      [{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" } as any],
      fingerprint,
    );
    expect(stillUnscored).toHaveLength(0);
  });

  it("records zero cost with via: subscription, and never fabricates token counts", async () => {
    const store = openSeenStore(":memory:");
    const { entry } = await runFinish(
      { inventory, profile, store, logDir: tmpLogDir() },
      candidatesFile(),
      extractionsFile(),
    );
    expect(entry.via).toBe("subscription");
    expect(entry.usage).toEqual({
      calls: 0,
      callsWithoutUsage: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
    });
    store.close();
  });

  it("writes all three sinks: the JSONL log, the readable report, and the database run", async () => {
    const store = openSeenStore(":memory:");
    const logDir = tmpLogDir();
    const { entry, logPath, reportPath, runId } = await runFinish(
      { inventory, profile, store, logDir },
      candidatesFile(),
      extractionsFile(),
    );

    // JSONL: one parseable line, same fields the bot's own entry carries.
    const jsonlLine = readFileSync(logPath, "utf8").trim();
    const parsed = JSON.parse(jsonlLine);
    expect(parsed.via).toBe("subscription");
    expect(parsed.results).toHaveLength(1);

    // Readable report: produced by the SAME formatRunReport the bot calls —
    // proven here by literal equality with a direct call, not by re-deriving
    // the format independently.
    const reportBody = readFileSync(reportPath, "utf8");
    expect(reportBody).toBe(formatRunReport(entry) + "\n\n");
    expect(reportBody).toContain("KEYWORDS IN THIS POSTING");
    expect(reportBody).toContain("ADD TO YOUR RESUME");

    // Database: recordRun + markScored + saveGaps.
    const dbRun = store.lastRun();
    expect(dbRun?.id).toBe(runId);
    expect(dbRun?.results.map((r) => r.jobId)).toEqual(["s:1"]);
    expect(store.loadGaps()).toEqual([{ keyword: "Docker", postings: 1 }]);

    store.close();
  });

  it("warns but does not throw when the keyword inventory changed since candidates.ts ran, and still marks scored against the current fingerprint", async () => {
    const store = openSeenStore(":memory:");
    const stale = candidatesFile({ fingerprint: "stale-fingerprint-from-an-earlier-run" });
    await expect(
      runFinish({ inventory, profile, store, logDir: tmpLogDir() }, stale, extractionsFile()),
    ).resolves.toBeDefined();

    const fingerprint = inventoryFingerprint(inventory);
    const stillUnscored = store.filterUnscored(
      [{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" } as any],
      fingerprint,
    );
    expect(stillUnscored).toHaveLength(0);
    store.close();
  });
});
