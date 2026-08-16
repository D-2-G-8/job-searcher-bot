import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openSeenStore } from "../../src/store/seen.ts";
import type { Job } from "../../src/pipeline/types.ts";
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
