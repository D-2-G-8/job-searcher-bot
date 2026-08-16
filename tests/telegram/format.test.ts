import { describe, expect, it } from "vitest";
import {
  formatCard,
  formatLocationTags,
  formatSuggestions,
  formatSummary,
  formatUsageLine,
  formatUsageShort,
} from "../../src/telegram/format.ts";
import type { ScoredJob } from "../../src/pipeline/types.ts";
import type { Suggestion } from "../../src/pipeline/suggest.ts";
import type { UsageTotals } from "../../src/usage/meter.ts";

const zeroUsage: UsageTotals = {
  calls: 0,
  callsWithoutUsage: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
};

const scored: ScoredJob = {
  job: {
    id: "anthropic:1",
    sourceId: "anthropic",
    title: "Staff Software Engineer, People Products",
    company: "Anthropic",
    location: "Remote-Friendly (Travel Required) | San Francisco, CA",
    locationTags: ["remote", "usa"],
    url: "https://job-boards.greenhouse.io/anthropic/jobs/1",
    text: "t",
    language: "en",
    departments: [],
    updatedAt: "2026-08-01T00:00:00Z",
  },
  coverage: {
    required: ["Fullstack", "tech lead", "LLM-native", "HR systems"],
    matched: [
      { required: "Fullstack", creditedTo: "full-stack", via: "exact" },
      { required: "tech lead", creditedTo: "tech lead", via: "exact" },
      { required: "LLM-native", creditedTo: "LLM", via: "exact" },
    ],
    missing: ["HR systems"],
    percent: 75,
  },
  band: "close",
};

describe("formatCard", () => {
  it("leads with the band marker, percentage and title", () => {
    expect(formatCard(scored).split("\n")[0]).toBe(
      "🟡 75% · Staff Software Engineer, People Products",
    );
  });

  it("states how many requirements were covered out of how many", () => {
    expect(formatCard(scored)).toContain("Covered 3 of 4 required keywords");
  });

  it("lists every missing keyword — this is the actionable part", () => {
    expect(formatCard(scored)).toContain("Missing: HR systems");
  });

  it("uses the green marker for the apply band", () => {
    const applyBand = { ...scored, band: "apply" as const, coverage: { ...scored.coverage, percent: 96 } };
    expect(formatCard(applyBand).startsWith("🟢 96% ")).toBe(true);
  });

  it("says so plainly when nothing is missing", () => {
    const full = {
      ...scored,
      band: "apply" as const,
      coverage: { ...scored.coverage, missing: [], percent: 100 },
    };
    expect(formatCard(full)).toContain("Nothing missing");
  });

  it("includes the location label and the link", () => {
    const card = formatCard(scored);
    expect(card).toContain("🏠 remote");
    expect(card).toContain("https://job-boards.greenhouse.io/anthropic/jobs/1");
  });

  it("never silently truncates the missing list", () => {
    const many = {
      ...scored,
      coverage: {
        ...scored.coverage,
        missing: Array.from({ length: 25 }, (_, i) => `kw-${i}`),
      },
    };
    const card = formatCard(many);
    for (let i = 0; i < 25; i += 1) expect(card).toContain(`kw-${i}`);
  });

  it("marks a model-inferred credit so an inferred match is not read as a literal one", () => {
    const inferred = {
      ...scored,
      coverage: {
        ...scored.coverage,
        matched: [
          { required: "Fullstack", creditedTo: "full-stack", via: "exact" as const },
          { required: "LLM-native", creditedTo: "LLM", via: "model" as const },
        ],
      },
    };
    const card = formatCard(inferred);
    expect(card).toContain("1 inferred");
  });
});

describe("formatLocationTags", () => {
  it.each([
    [["remote", "usa"], "🏠 remote"],
    [["usa"], "✈️ US relocation"],
    [["europe-onsite"], "🇪🇺 Europe onsite"],
    [["portugal"], "🇵🇹 Portugal"],
    [["other"], "🌍 other"],
  ])("renders %j", (tags, expected) => {
    expect(formatLocationTags(tags as any)).toBe(expected);
  });
});

describe("formatSummary", () => {
  const summary = {
    fetched: 427,
    filtered: 249,
    droppedForRole: 0,
    droppedRoleTitles: [],
    alreadySent: 12,
    screened: 30,
    alreadyScored: 0,
    droppedForBudget: 0,
    judged: 28,
    unscored: 2,
    below: 18,
    sourceErrors: [],
    modelErrors: [],
    usage: zeroUsage,
  };

  it("accounts for every stage so a small result set is explainable", () => {
    const text = formatSummary(summary, 10);
    expect(text).toContain("427");
    expect(text).toContain("already sent: 12");
    expect(text).toContain("below the bar: 18");
    expect(text).toContain("not scored: 2");
    expect(text).toContain("sent: 10");
  });

  it("reports how many postings were already scored against the current inventory, so the owner can see a run advance", () => {
    const text = formatSummary({ ...summary, alreadyScored: 175 }, 10);
    expect(text).toContain("175 already scored");
  });

  it("names a failed source instead of hiding it", () => {
    expect(formatSummary({ ...summary, sourceErrors: ["anthropic: 503"] }, 0)).toContain(
      "anthropic: 503",
    );
  });

  it("says plainly when nothing cleared the bar", () => {
    expect(formatSummary({ ...summary, below: 30 }, 0)).toContain("Nothing cleared the bar");
  });

  it("reports how many postings were dropped for the budget cap rather than hiding the drop", () => {
    const text = formatSummary({ ...summary, screened: 205, droppedForBudget: 175 }, 10);
    expect(text).toContain("Screened to 205");
    expect(text).toContain("175 dropped for budget");
  });

  it("says nothing about a budget drop when nothing was dropped", () => {
    expect(formatSummary(summary, 10)).not.toContain("dropped for budget");
  });

  it("reports how many postings the role filter dropped for wrong profession, never silently (D-20)", () => {
    const text = formatSummary({ ...summary, filtered: 2597, droppedForRole: 601, fetched: 2818 }, 10);
    expect(text).toContain("Fetched 2818 · after filters 2597 (601 wrong profession)");
  });

  it("says nothing about wrong profession when the role filter dropped nothing", () => {
    expect(formatSummary(summary, 10)).not.toContain("wrong profession");
  });

  it("names a model failure instead of hiding it in the unscored count", () => {
    expect(
      formatSummary({ ...summary, modelErrors: ["extract: 401 invalid x-api-key"] }, 10),
    ).toContain("extract: 401 invalid x-api-key");
  });

  it("reports failed card deliveries so the owner knows they were not marked as sent", () => {
    expect(formatSummary(summary, 8, 2)).toContain("Could not deliver 2 card");
  });

  it("reports token spend and estimated cost, labelled as an estimate, and never as a bill", () => {
    const usage: UsageTotals = {
      calls: 32,
      callsWithoutUsage: 0,
      inputTokens: 1_200_000,
      outputTokens: 46_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 7.15,
    };
    const text = formatSummary({ ...summary, usage }, 10);
    expect(text).toContain("💸 32 model calls · 1.2M in / 46k out · ~$7.15 (estimate)");
  });

  it("surfaces callsWithoutUsage in the summary line when some calls could not be measured", () => {
    const usage: UsageTotals = {
      calls: 32,
      callsWithoutUsage: 3,
      inputTokens: 1_200_000,
      outputTokens: 46_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 7.15,
    };
    const text = formatSummary({ ...summary, usage }, 10);
    expect(text).toContain(
      "💸 32 model calls · 1.2M in / 46k out · ~$7.15 (estimate, 3 calls unmeasured)",
    );
  });

  it("says nothing about delivery failures when there were none", () => {
    expect(formatSummary(summary, 10)).not.toContain("Could not deliver");
  });
});

describe("formatSuggestions", () => {
  const covered: Suggestion = {
    keyword: "API design",
    verdict: "covered",
    wording: "Designed the ingestion pipeline's service APIs and their contracts.",
    fromBullet: "Delivered a distributed ingestion pipeline to production",
  };
  const unclear: Suggestion = { keyword: "GraphQL", verdict: "unclear", wording: null, fromBullet: null };
  const absent: Suggestion = { keyword: "Rust", verdict: "absent", wording: null, fromBullet: null };

  it("says so plainly when there are no suggestions", () => {
    expect(formatSuggestions([])).toContain("No suggestions");
  });

  it("gives a covered suggestion its proposed wording and the bullet it cites", () => {
    const text = formatSuggestions([covered]);
    expect(text).toContain("API design");
    expect(text).toContain("Designed the ingestion pipeline's service APIs and their contracts.");
    expect(text).toContain("Delivered a distributed ingestion pipeline to production");
  });

  it("lists an unclear keyword without inventing wording for it", () => {
    const text = formatSuggestions([unclear]);
    expect(text).toContain("GraphQL");
    expect(text).not.toContain("add:");
  });

  it("reports an absent keyword as plainly as the other two verdicts (D-14)", () => {
    const text = formatSuggestions([absent]);
    expect(text).toContain("Rust");
    expect(text).toContain("do not add");
  });

  it("separates all three verdicts when a batch contains every kind", () => {
    const text = formatSuggestions([covered, unclear, absent]);
    expect(text).toContain("API design");
    expect(text).toContain("GraphQL");
    expect(text).toContain("Rust");
  });

  it("tells her nothing here has been written to her resume or the inventory (D-15)", () => {
    expect(formatSuggestions([covered])).toContain("config/keywords.yaml");
  });
});

describe("formatUsageShort", () => {
  it("abbreviates tokens (k / M) and shows the running estimated cost — no call count, no 'estimate' label", () => {
    const usage: UsageTotals = {
      calls: 5,
      callsWithoutUsage: 0,
      inputTokens: 142_000,
      outputTokens: 8_400,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.92,
    };
    expect(formatUsageShort(usage)).toBe("142k in / 8.4k out · ~$0.92");
  });

  it("abbreviates into millions once input tokens cross 1M", () => {
    const usage: UsageTotals = { ...zeroUsage, inputTokens: 1_200_000, outputTokens: 46_000, costUsd: 7.15 };
    expect(formatUsageShort(usage)).toBe("1.2M in / 46k out · ~$7.15");
  });

  it("shows raw counts under 1000 without a suffix", () => {
    const usage: UsageTotals = { ...zeroUsage, inputTokens: 500, outputTokens: 12, costUsd: 0 };
    expect(formatUsageShort(usage)).toBe("500 in / 12 out · ~$0.00");
  });
});

describe("formatUsageLine", () => {
  it("pins the fully-measured form", () => {
    const usage: UsageTotals = {
      calls: 32,
      callsWithoutUsage: 0,
      inputTokens: 1_200_000,
      outputTokens: 46_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 7.15,
    };
    expect(formatUsageLine(usage)).toBe("💸 32 model calls · 1.2M in / 46k out · ~$7.15 (estimate)");
  });

  it("pins the form with unmeasured calls called out", () => {
    const usage: UsageTotals = {
      calls: 32,
      callsWithoutUsage: 3,
      inputTokens: 1_200_000,
      outputTokens: 46_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 7.15,
    };
    expect(formatUsageLine(usage)).toBe(
      "💸 32 model calls · 1.2M in / 46k out · ~$7.15 (estimate, 3 calls unmeasured)",
    );
  });
});
