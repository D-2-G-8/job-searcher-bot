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
    expect(profile.thresholds).toEqual({ apply: 95, close: 80 });
    expect(profile.topN).toBe(10);
  });

  it("ships an empty stop-word list, per D-8", () => {
    expect(loadProfile(aboutMe, yaml).stopWords).toEqual([]);
  });

  it("reads the configured excludedRoles list (spec D-17)", () => {
    const roles = loadProfile(aboutMe, yaml).excludedRoles;
    expect(roles).toContain("account executive");
    expect(roles).toContain("product manager");
    // Deliberately absent per the profile.yaml comment — see the hardFilter
    // canary test for why a bare "engineer" pattern would be wrong.
    expect(roles).not.toContain("engineer");
  });

  it("defaults excludedRoles to an empty array when absent", () => {
    const withoutRoles = yaml.replace(/excludedRoles:\n(?:\s+-.*\n)+/, "");
    expect(loadProfile(aboutMe, withoutRoles).excludedRoles).toEqual([]);
  });

  it("reads the configured screenFloor (5) and defaults it to 3 when absent", () => {
    expect(loadProfile(aboutMe, yaml).screenFloor).toBe(5);
    const withoutFloor = yaml.replace(/screenFloor:\s*\d+\n/, "");
    expect(loadProfile(aboutMe, withoutFloor).screenFloor).toBe(3);
  });

  it("rejects a negative screenFloor", () => {
    const negative = yaml.replace(/screenFloor: \d+/, "screenFloor: -1");
    expect(() => loadProfile(aboutMe, negative)).toThrow(/screenFloor/i);
  });

  it("rejects a close threshold above the apply threshold", () => {
    const bad = yaml.replace("close: 80", "close: 99");
    expect(() => loadProfile(aboutMe, bad)).toThrow(/threshold/i);
  });

  it("reads the configured language and defaults to English when absent (D-5)", () => {
    expect(loadProfile(aboutMe, yaml).language).toBe("en");

    const russian = yaml.replace("language: en", "language: ru");
    expect(loadProfile(aboutMe, russian).language).toBe("ru");

    const noLanguage = yaml.replace(/language:\s*\w+\n?/, "");
    expect(loadProfile(aboutMe, noLanguage).language).toBe("en");
  });
});
