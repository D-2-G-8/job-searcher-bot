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
  excludedRoles: [],
  excludedRolesStrict: [],
  screenFloor: 3,
  thresholds: { apply: 95, close: 80 },
  topN: 10,
  maxJudge: 30,
  language: "en",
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

  it("never drops a posting for a skill the resume does not claim (D-7)", () => {
    const jobs = [
      job({ id: "s:5", title: "Staff Engineer", text: "Strong proficiency in Python and Rust." }),
    ];
    expect(hardFilter(jobs, base).kept).toHaveLength(1);
  });
});

describe("role filter (spec D-17, D-18)", () => {
  const profile = (excludedRoles: string[]) =>
    ({ excludedDepartments: [], stopWords: [], excludedRoles, excludedRolesStrict: [] }) as unknown as Profile;

  it("drops a title naming another profession", () => {
    const { kept, dropped } = hardFilter([job({ title: "Strategic Account Executive" })], profile(["account executive"]));
    expect(kept).toHaveLength(0);
    expect(dropped[0]!.reason).toBe("role: account executive");
  });

  it("KEEPS Member of Technical Staff — the canary for a keep-list mistake", () => {
    const { kept } = hardFilter([job({ title: "Member of Technical Staff" })], profile(["account executive", "product manager"]));
    expect(kept).toHaveLength(1);
  });

  it("reads the title only, never the body (D-17)", () => {
    const j = job({ title: "Senior Backend Engineer", text: "You will partner with our account executive team daily." });
    expect(hardFilter([j], profile(["account executive"])).kept).toHaveLength(1);
  });

  it("matches on word boundaries, not substrings", () => {
    // "manager" must not fire on "Engineering Manager Tools" style titles via
    // a bare substring, and must not fire inside another word.
    expect(hardFilter([job({ title: "Managerial Systems Engineer" })], profile(["manager"])).kept).toHaveLength(1);
  });

  it("is case-insensitive", () => {
    expect(hardFilter([job({ title: "PRODUCT MANAGER" })], profile(["product manager"])).kept).toHaveLength(0);
  });

  it("keeps everything when the list is empty", () => {
    expect(hardFilter([job({ title: "Account Executive" })], profile([])).kept).toHaveLength(1);
  });

  it("never consults skills or seniority (D-18)", () => {
    const j = job({ title: "Software Engineer", text: "Rust and Kubernetes required." });
    expect(hardFilter([j], profile(["account executive"])).kept).toHaveLength(1);
  });
});

describe("engineering rescue (fix round 1 on Task 22): a deny-pattern hit is overridden when the title also names an engineering role", () => {
  const profile = (excludedRoles: string[]) =>
    ({ excludedDepartments: [], stopWords: [], excludedRoles, excludedRolesStrict: [] }) as unknown as Profile;

  it("rescues 'Senior Frontend Engineer, Marketing Website' from the marketing pattern", () => {
    const j = job({ title: "Senior Frontend Engineer, Marketing Website" });
    expect(hardFilter([j], profile(["marketing"])).kept).toHaveLength(1);
  });

  it("rescues 'Software Engineer - Customer Success' from the customer success pattern", () => {
    const j = job({ title: "Software Engineer - Customer Success" });
    expect(hardFilter([j], profile(["customer success"])).kept).toHaveLength(1);
  });

  it("rescues 'Design Engineer, Growth & Marketing' from the marketing pattern", () => {
    const j = job({ title: "Design Engineer, Growth & Marketing" });
    expect(hardFilter([j], profile(["marketing"])).kept).toHaveLength(1);
  });

  it("does NOT rescue 'Member of Technical Staff (Product Data Scientist, Search Quality)' — no engineering word in the title, so the rescue must not fire", () => {
    const j = job({ title: "Member of Technical Staff (Product Data Scientist, Search Quality)" });
    const { kept, dropped } = hardFilter([j], profile(["data scientist"]));
    expect(kept).toHaveLength(0);
    expect(dropped[0]!.reason).toBe("role: data scientist");
  });

  it("still drops a plain 'Product Manager' — no engineering word to rescue it", () => {
    const j = job({ title: "Product Manager" });
    expect(hardFilter([j], profile(["product manager"])).kept).toHaveLength(0);
  });

  it("boundary case: 'Engineering Manager, Platform' survives, but not because of the rescue — none of the owner's configured manager patterns (account/technical account/program/engagement/general/compliance manager) match it at all, so the deny check never fires. This is a genuine gap in the pattern list, not a rescue outcome, and the owner may want it either way.", () => {
    const ownerManagerPatterns = [
      "account manager",
      "technical account manager",
      "program manager",
      "engagement manager",
      "general manager",
      "compliance manager",
    ];
    const j = job({ title: "Engineering Manager, Platform" });
    const { kept, dropped } = hardFilter([j], profile(ownerManagerPatterns));
    expect(kept).toHaveLength(1);
    expect(dropped).toHaveLength(0);
  });
});

describe("strict role list — management the engineering rescue may not rescue", () => {
  const p = (strict: string[], roles: string[] = []) =>
    ({
      excludedDepartments: [],
      stopWords: [],
      excludedRoles: roles,
      excludedRolesStrict: strict,
    }) as unknown as Profile;

  const MGMT = ["manager", "management", "head of", "director", "vp", "chief"];
  const t = (title: string) => job({ title });

  it.each([
    "Engineering Manager, Inference",
    "Software Engineering Manager, Public Sector",
    "Software Security Engineering Manager, Secure Frameworks",
    "Manager, Forward Deployed Engineer (FDE), Life Sciences",
    "Head of Product Security",
    "VP, Global Developer Relations",
    "Full-Stack Engineering Manager",
    "Developer Community Manager",
  ])("drops %s despite its engineering words", (title) => {
    expect(hardFilter([t(title)], p(MGMT)).kept).toHaveLength(0);
  });

  // The six real postings a flat whole-title match would have destroyed.
  it.each([
    "Software Engineer, Fleet Management",
    "Software Engineer, Ads Manager",
    "Systems Software Engineer, Management Plane",
    "Software Engineer, Frontier Systems - Power Management",
    "Senior Analyst Engineer - Intelligence Management",
    "Senior Frontend Engineer, Marketing Website",
  ])("KEEPS %s — the management word names the domain, not the role", (title) => {
    expect(hardFilter([t(title)], p(MGMT, ["marketing"])).kept).toHaveLength(1);
  });

  it("reports the strict pattern as the reason", () => {
    expect(hardFilter([t("Engineering Manager, Inference")], p(MGMT)).dropped[0]!.reason).toBe(
      "role: manager",
    );
  });

  it("keeps everything when the strict list is empty", () => {
    expect(hardFilter([t("Engineering Manager, Inference")], p([])).kept).toHaveLength(1);
  });
});
