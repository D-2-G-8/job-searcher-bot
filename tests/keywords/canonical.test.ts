import { describe, expect, it } from "vitest";
import { canonical } from "../../src/keywords/canonical.ts";

describe("canonical", () => {
  it.each([
    ["Node.js", "nodejs"],
    ["node js", "nodejs"],
    ["NODE.JS", "nodejs"],
    ["  Node.js  ", "nodejs"],
    ["event-driven", "eventdriven"],
    ["event driven", "eventdriven"],
    ["human-in-the-loop", "humanintheloop"],
    ["0-to-1", "0to1"],
    ["PostgreSQL", "postgresql"],
    ["CI/CD", "cicd"],
  ])("reduces %j to %j", (input, expected) => {
    expect(canonical(input)).toBe(expected);
  });

  it("keeps distinct terms distinct", () => {
    expect(canonical("React")).not.toBe(canonical("React Native"));
    expect(canonical("evals")).not.toBe(canonical("evaluation"));
  });

  it("returns an empty string for input with no alphanumerics", () => {
    expect(canonical("  ---  ")).toBe("");
  });
});
