import { describe, expect, it } from "vitest";
import { openSeenStore } from "../../src/store/seen.ts";
import type { Job } from "../../src/pipeline/types.ts";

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
