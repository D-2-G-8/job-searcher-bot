import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openSeenStore } from "../../src/store/seen.ts";
import type { NewRun, PersistedRunResult } from "../../src/store/seen.ts";
import type { Coverage, Job, RunSummary } from "../../src/pipeline/types.ts";
import type { UsageTotals } from "../../src/usage/meter.ts";

function usage(over: Partial<UsageTotals> = {}): UsageTotals {
  return {
    calls: 2,
    callsWithoutUsage: 0,
    inputTokens: 1000,
    outputTokens: 100,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.0075,
    ...over,
  };
}

function job(id: string, updatedAt = "2026-08-01T00:00:00Z"): Job {
  return {
    id,
    sourceId: "s",
    title: "Staff Software Engineer",
    company: "Anthropic",
    location: "San Francisco, CA",
    locationTags: ["usa"],
    url: `https://example.com/${id}`,
    text: "text",
    language: "en",
    departments: [],
    updatedAt,
  };
}

function runSummary(over: Partial<RunSummary> = {}): RunSummary {
  return {
    fetched: 30,
    filtered: 30,
    droppedForRole: 0,
    droppedRoleTitles: [],
    alreadySent: 0,
    screened: 30,
    alreadyScored: 0,
    droppedForBudget: 0,
    judged: 30,
    unscored: 0,
    below: 28,
    sourceErrors: [],
    modelErrors: [],
    usage: usage(),
    ...over,
  };
}

function runResult(over: Partial<PersistedRunResult> = {}): PersistedRunResult {
  const coverage: Coverage = {
    required: ["Kafka", "PostgreSQL"],
    matched: [{ required: "Kafka", creditedTo: "Kafka", via: "exact" }],
    missing: ["PostgreSQL"],
    percent: 50,
  };
  return {
    jobId: "s:1",
    title: "Staff Software Engineer",
    company: "Anthropic",
    url: "https://example.com/1",
    percent: 50,
    band: "below",
    coverage,
    ...over,
  };
}

function newRun(over: Partial<NewRun> = {}): NewRun {
  return {
    startedAt: "2026-08-16T10:00:00Z",
    finishedAt: "2026-08-16T10:05:00Z",
    summary: runSummary(),
    usage: usage(),
    results: [runResult()],
    ...over,
  };
}

describe("seen store", () => {
  it("treats everything as new before anything is marked", () => {
    const store = openSeenStore(":memory:");
    expect(store.filterNew([job("a"), job("b")]).map((j) => j.id)).toEqual(["a", "b"]);
    store.close();
  });

  it("filters out what has already been sent", () => {
    const store = openSeenStore(":memory:");
    store.markSent([job("a")]);
    expect(store.filterNew([job("a"), job("b")]).map((j) => j.id)).toEqual(["b"]);
    expect(store.count()).toBe(1);
    store.close();
  });

  it("returns a posting again once its updatedAt changes (D-6)", () => {
    const store = openSeenStore(":memory:");
    store.markSent([job("a", "2026-08-01T00:00:00Z")]);
    const edited = job("a", "2026-08-14T00:00:00Z");
    expect(store.filterNew([edited]).map((j) => j.id)).toEqual(["a"]);
    store.close();
  });

  it("is idempotent when the same posting is marked twice", () => {
    const store = openSeenStore(":memory:");
    store.markSent([job("a")]);
    store.markSent([job("a")]);
    expect(store.count()).toBe(1);
    store.close();
  });

  it("clears everything on reset", () => {
    const store = openSeenStore(":memory:");
    store.markSent([job("a"), job("b")]);
    store.reset();
    expect(store.count()).toBe(0);
    expect(store.filterNew([job("a")]).map((j) => j.id)).toEqual(["a"]);
    store.close();
  });
});

describe("scored records", () => {
  const FP = "fingerprint-v1";

  it("treats everything as unscored before anything is marked", () => {
    const store = openSeenStore(":memory:");
    expect(store.filterUnscored([job("a"), job("b")], FP).map((j) => j.id)).toEqual(["a", "b"]);
    store.close();
  });

  it("skips a posting already scored against the same inventory", () => {
    const store = openSeenStore(":memory:");
    store.markScored([job("a")], FP);
    expect(store.filterUnscored([job("a"), job("b")], FP).map((j) => j.id)).toEqual(["b"]);
    expect(store.scoredCount()).toBe(1);
    store.close();
  });

  it("re-opens every posting when the inventory fingerprint changes", () => {
    const store = openSeenStore(":memory:");
    store.markScored([job("a"), job("b")], FP);
    expect(store.filterUnscored([job("a"), job("b")], "fingerprint-v2").map((j) => j.id)).toEqual([
      "a",
      "b",
    ]);
    store.close();
  });

  it("re-opens a posting whose updatedAt changed, like the sent record does", () => {
    const store = openSeenStore(":memory:");
    store.markScored([job("a", "2026-08-01T00:00:00Z")], FP);
    const edited = job("a", "2026-08-14T00:00:00Z");
    expect(store.filterUnscored([edited], FP).map((j) => j.id)).toEqual(["a"]);
    store.close();
  });

  it("keeps sent and scored independent", () => {
    const store = openSeenStore(":memory:");
    store.markScored([job("a")], FP);
    expect(store.count()).toBe(0);
    expect(store.scoredCount()).toBe(1);
    store.markSent([job("b")]);
    expect(store.filterUnscored([job("b")], FP).map((j) => j.id)).toEqual(["b"]);
    store.close();
  });

  it("clears both tables on reset", () => {
    const store = openSeenStore(":memory:");
    store.markSent([job("a")]);
    store.markScored([job("a")], FP);
    store.reset();
    expect(store.count()).toBe(0);
    expect(store.scoredCount()).toBe(0);
    store.close();
  });

  it("is idempotent when the same posting is scored twice", () => {
    const store = openSeenStore(":memory:");
    store.markScored([job("a")], FP);
    store.markScored([job("a")], FP);
    expect(store.scoredCount()).toBe(1);
    store.close();
  });
});

describe("usage", () => {
  it("starts at zero before any run is recorded", () => {
    const store = openSeenStore(":memory:");
    expect(store.lifetimeUsage()).toEqual({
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

  it("sums recorded runs into the lifetime total", () => {
    const store = openSeenStore(":memory:");
    store.recordUsage(usage({ calls: 2, inputTokens: 1000, outputTokens: 100, costUsd: 0.0075 }));
    store.recordUsage(usage({ calls: 3, inputTokens: 500, outputTokens: 50, costUsd: 0.005 }));
    const lifetime = store.lifetimeUsage();
    expect(lifetime.calls).toBe(5);
    expect(lifetime.inputTokens).toBe(1500);
    expect(lifetime.outputTokens).toBe(150);
    expect(lifetime.costUsd).toBeCloseTo(0.0125, 10);
    store.close();
  });

  it("does not track callsWithoutUsage across runs — lifetimeUsage always reports 0 for it", () => {
    const store = openSeenStore(":memory:");
    store.recordUsage(usage({ callsWithoutUsage: 7 }));
    expect(store.lifetimeUsage().callsWithoutUsage).toBe(0);
    store.close();
  });

  it("leaves lifetime usage intact after reset() — spend history is not part of what /reset forgets", () => {
    const store = openSeenStore(":memory:");
    store.markSent([job("a")]);
    store.markScored([job("b")], "fp");
    store.recordUsage(usage({ calls: 4, inputTokens: 2000, outputTokens: 200, costUsd: 0.015 }));

    store.reset();

    expect(store.count()).toBe(0);
    expect(store.scoredCount()).toBe(0);
    const lifetime = store.lifetimeUsage();
    expect(lifetime.calls).toBe(4);
    expect(lifetime.inputTokens).toBe(2000);
    expect(lifetime.costUsd).toBeCloseTo(0.015, 10);
    store.close();
  });

  it("keeps a separate row per recordUsage call rather than overwriting", () => {
    const store = openSeenStore(":memory:");
    store.recordUsage(usage({ calls: 1 }));
    store.recordUsage(usage({ calls: 1 }));
    store.recordUsage(usage({ calls: 1 }));
    expect(store.lifetimeUsage().calls).toBe(3);
    store.close();
  });
});

describe("gap persistence — /gaps must survive a bot restart", () => {
  const gaps = [
    { keyword: "Rust", postings: 12 },
    { keyword: "Kubernetes", postings: 7 },
  ];

  it("reads back nothing before any run", () => {
    const store = openSeenStore(":memory:");
    expect(store.loadGaps()).toBeNull();
    store.close();
  });

  it("round-trips a gap report", () => {
    const store = openSeenStore(":memory:");
    store.saveGaps(gaps as never);
    expect(store.loadGaps()).toEqual(gaps);
    store.close();
  });

  it("keeps only the latest run's report", () => {
    const store = openSeenStore(":memory:");
    store.saveGaps(gaps as never);
    store.saveGaps([{ keyword: "Go", postings: 1 }] as never);
    expect(store.loadGaps()).toEqual([{ keyword: "Go", postings: 1 }]);
    store.close();
  });

  it("survives /reset — the report is resume advice, not sent history", () => {
    const store = openSeenStore(":memory:");
    store.saveGaps(gaps as never);
    store.reset();
    expect(store.loadGaps()).toEqual(gaps);
    store.close();
  });

  it("reads a corrupted payload as no-run rather than throwing", () => {
    // Written through a second connection to the SAME file, so the corrupt row
    // is genuinely the one loadGaps reads. An in-memory database would give
    // each connection its own empty copy and the assertion would hold for the
    // wrong reason.
    const file = join(mkdtempSync(join(tmpdir(), "seen-")), "s.sqlite");
    const store = openSeenStore(file);
    store.saveGaps([{ keyword: "Rust", postings: 12 }] as never);
    expect(store.loadGaps()).not.toBeNull();

    const raw = new DatabaseSync(file);
    raw.prepare("UPDATE gaps SET payload = ? WHERE id = 1").run("{not json");
    raw.close();

    const reopened = openSeenStore(file);
    expect(reopened.loadGaps()).toBeNull();
    reopened.close();
    store.close();
  });
});

describe("persisted runs (Task 23) — nothing a run paid for may be lost", () => {
  it("reports no run before anything is recorded", () => {
    const store = openSeenStore(":memory:");
    expect(store.lastRun()).toBeNull();
    expect(store.runCount()).toBe(0);
    store.close();
  });

  it("returns the assigned run id", () => {
    const store = openSeenStore(":memory:");
    const id = store.recordRun(newRun());
    expect(id).toBeGreaterThan(0);
    store.close();
  });

  it("round-trips a run's summary, usage and every result, coverage included", () => {
    const store = openSeenStore(":memory:");
    const results = [
      runResult({ jobId: "s:1", percent: 34, band: "below" }),
      runResult({ jobId: "s:2", percent: 96, band: "apply" }),
    ];
    store.recordRun(newRun({ results }));

    const last = store.lastRun();
    expect(last).not.toBeNull();
    expect(last!.summary).toEqual(runSummary());
    expect(last!.usage).toEqual(usage());
    expect(last!.results).toEqual(results);
    store.close();
  });

  it("never abbreviates a required-keyword list in the database copy either", () => {
    const store = openSeenStore(":memory:");
    const required = Array.from({ length: 80 }, (_, i) => `kw-${i}`);
    store.recordRun(
      newRun({
        results: [
          runResult({
            coverage: { required, matched: [], missing: required, percent: 0 },
          }),
        ],
      }),
    );
    expect(store.lastRun()!.results[0]!.coverage.required).toHaveLength(80);
  });

  it("keeps matched[].via, the credit that tells the model apart from an exact hit", () => {
    const store = openSeenStore(":memory:");
    store.recordRun(
      newRun({
        results: [
          runResult({
            coverage: {
              required: ["Kubernetes"],
              matched: [{ required: "Kubernetes", creditedTo: "K8s", via: "model" }],
              missing: [],
              percent: 100,
            },
          }),
        ],
      }),
    );
    expect(store.lastRun()!.results[0]!.coverage.matched[0]!.via).toBe("model");
  });

  it("reports lastRun as the most recently recorded run, not the first", () => {
    const store = openSeenStore(":memory:");
    store.recordRun(newRun({ startedAt: "2026-08-15T00:00:00Z" }));
    store.recordRun(newRun({ startedAt: "2026-08-16T00:00:00Z" }));
    expect(store.lastRun()!.startedAt).toBe("2026-08-16T00:00:00Z");
    expect(store.runCount()).toBe(2);
    store.close();
  });

  it("is not cleared by reset() — a run is what she paid for, not what she has sent", () => {
    const store = openSeenStore(":memory:");
    store.recordRun(newRun());
    store.reset();
    expect(store.lastRun()).not.toBeNull();
    expect(store.runCount()).toBe(1);
    store.close();
  });

  it("writes the run and all its results atomically: a failed result insert must not leave the run row orphaned", () => {
    const store = openSeenStore(":memory:");
    const duplicateJobId = [runResult({ jobId: "s:1" }), runResult({ jobId: "s:1" })];
    expect(() => store.recordRun(newRun({ results: duplicateJobId }))).toThrow();
    // The run row from the failed transaction must not have been committed —
    // a run half-written is worse than one not written, because it reads as
    // complete.
    expect(store.runCount()).toBe(0);
    expect(store.lastRun()).toBeNull();
    store.close();
  });

  it("survives a restart: a run recorded before close() is readable from a reopened handle on the same file", () => {
    const file = join(mkdtempSync(join(tmpdir(), "seen-")), "s.sqlite");
    const store = openSeenStore(file);
    const results = [runResult({ jobId: "s:1", percent: 34 })];
    store.recordRun(newRun({ results }));
    store.saveGaps([{ keyword: "Rust", postings: 12 }]);
    store.close();

    const reopened = openSeenStore(file);
    expect(reopened.lastRun()!.results).toEqual(results);
    expect(reopened.loadGaps()).toEqual([{ keyword: "Rust", postings: 12 }]);
    reopened.close();
  });
});
