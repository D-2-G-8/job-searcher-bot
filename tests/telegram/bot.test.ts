import { describe, expect, it, vi } from "vitest";
import { handleSearch, isAllowed } from "../../src/telegram/bot.ts";
import { formatGaps } from "../../src/telegram/format.ts";
import type { ScoredJob } from "../../src/pipeline/types.ts";

describe("isAllowed", () => {
  it("accepts the configured chat", () => expect(isAllowed(12345, 12345)).toBe(true));
  it("rejects any other chat", () => expect(isAllowed(999, 12345)).toBe(false));
  it("rejects an absent chat id", () => expect(isAllowed(undefined, 12345)).toBe(false));
});

describe("formatGaps", () => {
  it("lists the most demanded missing keywords with their posting counts", () => {
    const text = formatGaps([{ keyword: "Rust", postings: 12 }, { keyword: "Go", postings: 5 }], 10);
    expect(text).toContain("Rust");
    expect(text).toContain("12");
    expect(text).toContain("Go");
  });

  it("caps the list at the limit and says how many were left out", () => {
    const gaps = Array.from({ length: 30 }, (_, i) => ({ keyword: `kw-${i}`, postings: 30 - i }));
    const text = formatGaps(gaps, 10);
    expect(text).toContain("kw-0");
    expect(text).not.toContain("kw-25");
    expect(text).toContain("20 more");
  });

  it("says so plainly when there are no gaps", () => {
    expect(formatGaps([], 10)).toContain("No gaps");
  });
});

const scored: ScoredJob = {
  job: {
    id: "s:1", sourceId: "s", title: "Staff Software Engineer", company: "Anthropic",
    location: "San Francisco, CA", locationTags: ["usa"], url: "https://example.com/1",
    text: "t", language: "en", departments: [], updatedAt: "2026-08-01T00:00:00Z",
  },
  coverage: { required: ["Kafka"], matched: [{ required: "Kafka", creditedTo: "Kafka", via: "exact" }], missing: [], percent: 100 },
  band: "apply",
};

const summary = {
  fetched: 1, filtered: 1, alreadySent: 0, screened: 1,
  judged: 1, unscored: 0, below: 0, sourceErrors: [],
};

function harness(over: Record<string, unknown> = {}) {
  const sendCard = vi.fn(async (_text: string) => {});
  const markSent = vi.fn();
  const setGaps = vi.fn();
  return {
    sendCard, markSent, setGaps,
    deps: {
      run: vi.fn(async () => ({ sent: [scored], summary, gaps: [{ keyword: "Rust", postings: 3 }] })),
      sendCard,
      progress: { start: vi.fn(async () => {}), update: vi.fn(async () => {}) },
      markSent,
      setGaps,
      ...over,
    },
  };
}

describe("handleSearch", () => {
  it("sends one card per match and then the summary", async () => {
    const { deps, sendCard } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect(sendCard).toHaveBeenCalledTimes(2);
  });

  it("records postings as sent only after their card was delivered", async () => {
    const { deps, markSent } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect(markSent).toHaveBeenCalledWith([scored.job]);
  });

  it("does not record anything as sent when delivery fails", async () => {
    const { deps, markSent } = harness({
      sendCard: vi.fn(async () => {
        throw new Error("Telegram unavailable");
      }),
    });
    await expect(handleSearch(deps as any, { includeSeen: false })).rejects.toThrow();
    expect(markSent).not.toHaveBeenCalled();
  });

  it("stores the run's gaps so /gaps can report them without re-running", async () => {
    const { deps, setGaps } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect(setGaps).toHaveBeenCalledWith([{ keyword: "Rust", postings: 3 }]);
  });

  it("skips the seen store when running /search all", async () => {
    const { deps, markSent } = harness();
    await handleSearch(deps as any, { includeSeen: true });
    expect((deps.run as any).mock.calls[0][0].includeSeen).toBe(true);
    expect(markSent).not.toHaveBeenCalled();
  });

  it("still sends the summary when nothing matched", async () => {
    const { deps, sendCard } = harness({
      run: vi.fn(async () => ({ sent: [], summary: { ...summary, below: 5 }, gaps: [] })),
    });
    await handleSearch(deps as any, { includeSeen: false });
    expect(sendCard).toHaveBeenCalledTimes(1);
    expect(sendCard.mock.calls[0]![0]).toContain("Nothing cleared the bar");
  });
});
