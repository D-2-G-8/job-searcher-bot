import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyLocation } from "../../src/pipeline/classifyLocation.ts";

describe("classifyLocation", () => {
  it.each([
    ["San Francisco, CA | New York City, NY", ["usa"]],
    ["Remote-Friendly (Travel-Required) | San Francisco, CA", ["remote", "usa"]],
    [
      "Remote-Friendly, United States; San Francisco, CA | New York City, NY | Washington, DC",
      ["remote", "usa"],
    ],
    ["London, UK", ["europe-onsite"]],
    ["Dublin, IE", ["europe-onsite"]],
    ["Zürich, CH", ["europe-onsite"]],
    ["Lisbon, Portugal", ["portugal"]],
    ["Tokyo, Japan", ["other"]],
    ["Sydney, Australia", ["other"]],
    ["Wilmington, DE", ["usa"]],
    ["Munich, Germany", ["europe-onsite"]],
  ])("classifies %s", (input, expected) => {
    expect(classifyLocation(input).sort()).toEqual([...expected].sort());
  });

  it("never returns an empty tag list", () => {
    expect(classifyLocation("")).toEqual(["other"]);
  });
});

const cases = JSON.parse(
  readFileSync(new URL("../fixtures/location-strings.json", import.meta.url), "utf8"),
) as { location: string; expect: string[] }[];

describe("classifyLocation over real strings from all twenty boards", () => {
  for (const c of cases) {
    it(`classifies ${JSON.stringify(c.location)}`, () => {
      expect(classifyLocation(c.location).sort()).toEqual([...c.expect].sort());
    });
  }
});
