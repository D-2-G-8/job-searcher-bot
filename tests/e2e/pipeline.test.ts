import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { runSearch } from "../../src/run.ts";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";
import { loadProfile } from "../../src/profile/loadProfile.ts";
import { createGreenhouseSource } from "../../src/sources/greenhouse.ts";
import { openSeenStore } from "../../src/store/seen.ts";
import { computeCoverage } from "../../src/pipeline/coverage.ts";
import { formatCard, formatGaps } from "../../src/telegram/format.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const board = read("../fixtures/greenhouse-board.json");
const aboutMe = read("../fixtures/about-me-sample.md");
const inventory = loadKeywords(read("../../config/keywords.yaml"));
const profile = loadProfile(aboutMe, read("../../config/profile.yaml"));
const requirementSets = JSON.parse(read("../fixtures/requirement-sets.json")) as Record<string, string[]>;

describe("end to end", () => {
  it("goes from a board payload to a rendered card without a live model call", async () => {
    const store = openSeenStore(":memory:");

    const source = createGreenhouseSource({
      id: "anthropic",
      company: "Anthropic",
      board: "anthropic",
      fetchFn: (async () => new Response(board, { status: 200 })) as unknown as typeof fetch,
    });

    const scoreFn = vi.fn(async () => ({
      required: ["Kafka", "Rust"],
      matched: [{ required: "Kafka", creditedTo: "Kafka", via: "exact" as const }],
      missing: ["Rust"],
      percent: 96,
    }));

    const { sent, summary, gaps } = await runSearch(
      {
        sources: [source],
        profile,
        inventory,
        store,
        client: { messages: { parse: vi.fn() } } as any,
        screenFloor: 0,
        scoreFn: scoreFn as any,
      },
      { includeSeen: false, onStage: () => {} },
    );

    expect(summary.fetched).toBeGreaterThan(0);
    expect(sent.length).toBeGreaterThan(0);
    expect(formatCard(sent[0]!)).toContain("🟢 96% ·");
    expect(gaps).toEqual([{ keyword: "Rust", postings: sent.length }]);
    expect(formatGaps(gaps, 20)).toContain("Rust");

    // The seen store is written by the Telegram layer after delivery, never here.
    expect(store.count()).toBe(0);
    store.close();
  });

  it("computes a reproducible coverage figure for each checked-in requirement set", () => {
    const percents: Record<string, number> = {};
    for (const [name, required] of Object.entries(requirementSets)) {
      percents[name] = computeCoverage(required, inventory).percent;
    }
    // Pinned literally so a change in the inventory, the canonicaliser, or the
    // matcher shows up here as a diff rather than as a number nobody re-derives.
    // These are the Amendment 2 exact-matching baseline (28% average, 14-38%
    // range) — re-derived from the current config/keywords.yaml and requirement
    // fixtures via computeCoverage() when this test was last written. Update
    // these deliberately, when the inventory or matcher genuinely changes,
    // never to make a run pass.
    expect(percents).toEqual({
      "People Products": 38,
      Backend: 29,
      "Claude Code": 14,
      "Full-stack": 29,
    });
  });
});
