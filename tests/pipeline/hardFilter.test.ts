import { describe, expect, it } from "vitest";
import { hardFilter } from "../../src/pipeline/hardFilter.ts";
import type { Job } from "../../src/pipeline/types.ts";
import type { Profile } from "../../src/profile/types.ts";

function job(over: Partial<Job>): Job {
  return {
    id: "s:1",
    sourceId: "s",
    title: "Staff Software Engineer, Backend",
    company: "Anthropic",
    location: "San Francisco, CA",
    locationTags: ["usa"],
    url: "https://example.com/1",
    text: "Build large-scale backend systems.",
    language: "en",
    departments: ["Engineering & Design - Product"],
    updatedAt: "2026-08-01T00:00:00Z",
    ...over,
  };
}

const base: Profile = {
  bullets: [],
  target: "Senior/Staff full-stack with AI",
  stopWords: [],
  excludedDepartments: ["Finance"],
  proficiency: { python: "basic" },
  thresholds: { strong: 75, watch: 65 },
  topN: 10,
  maxJudge: 30,
};

describe("hardFilter", () => {
  it("keeps everything when no stop-words are configured (D-8 default)", () => {
    const jobs = [job({}), job({ id: "s:2", title: "Engineering Manager, Growth" })];
    expect(hardFilter(jobs, base).kept).toHaveLength(2);
  });

  it("drops a posting in an excluded department and records the reason", () => {
    const jobs = [job({ id: "s:3", departments: ["Finance"] })];
    const result = hardFilter(jobs, base);
    expect(result.kept).toHaveLength(0);
    expect(result.dropped[0]?.reason).toBe("department: Finance");
  });

  it("drops a posting whose title matches a stop-word, case-insensitively", () => {
    const profile = { ...base, stopWords: ["engineering manager"] };
    const jobs = [job({}), job({ id: "s:4", title: "Engineering Manager, Search" })];
    const result = hardFilter(jobs, profile);
    expect(result.kept.map((j) => j.id)).toEqual(["s:1"]);
    expect(result.dropped[0]?.reason).toBe("stop-word: engineering manager");
  });

  it("never drops a posting for a low-proficiency skill (D-7)", () => {
    const jobs = [
      job({ id: "s:5", title: "Staff Engineer", text: "Strong proficiency in Python and Rust." }),
    ];
    expect(hardFilter(jobs, base).kept).toHaveLength(1);
  });
});
