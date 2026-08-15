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
