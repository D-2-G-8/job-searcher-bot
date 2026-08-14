import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadProfile } from "../../src/profile/loadProfile.ts";

const aboutMe = readFileSync(
  new URL("../fixtures/about-me-sample.md", import.meta.url),
  "utf8",
);
const yaml = readFileSync(
  new URL("../../config/profile.yaml", import.meta.url),
  "utf8",
);

describe("loadProfile", () => {
  it("combines the resume bullets with the configured criteria", () => {
    const profile = loadProfile(aboutMe, yaml);
    expect(profile.bullets).toHaveLength(2);
    expect(profile.thresholds).toEqual({ strong: 75, watch: 65 });
    expect(profile.topN).toBe(10);
    expect(profile.proficiency.python).toBe("basic");
    expect(profile.proficiency.rust).toBe("none");
  });

  it("ships an empty stop-word list, per D-8", () => {
    expect(loadProfile(aboutMe, yaml).stopWords).toEqual([]);
  });

  it("rejects a proficiency level outside the five-point scale", () => {
    const bad = yaml.replace("python: basic", "python: dabbler");
    expect(() => loadProfile(aboutMe, bad)).toThrow(/proficiency/i);
  });

  it("rejects a watch threshold above the strong threshold", () => {
    const bad = yaml.replace("watch: 65", "watch: 90");
    expect(() => loadProfile(aboutMe, bad)).toThrow(/threshold/i);
  });
});
