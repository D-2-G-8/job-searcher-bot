import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAboutMe } from "../../src/profile/parseAboutMe.ts";

const sample = readFileSync(
  new URL("../fixtures/about-me-sample.md", import.meta.url),
  "utf8",
);

describe("parseAboutMe", () => {
  it("extracts company plus both language columns for every row", () => {
    expect(parseAboutMe(sample)).toEqual([
      {
        company: "Lada — Fullstack Senior Engineer",
        ru: "Вывела распределённую систему в production (Node.js, Kafka, PostgreSQL).",
        en: "Delivered a distributed ingestion pipeline to production (Node.js, Kafka, PostgreSQL).",
      },
      {
        company: "Leroy Merlin — Software Engineer / Tech Lead",
        ru: "Запустила как tech lead 0-to-1 user-facing продукт.",
        en: "Spearheaded a 0-to-1 user-facing product to production as tech lead.",
      },
    ]);
  });

  it("skips the separator row rather than emitting a bullet of dashes", () => {
    expect(parseAboutMe(sample).some((b) => b.ru.startsWith("---"))).toBe(false);
  });

  it("throws when the table has too few columns to hold both languages", () => {
    const broken = "| A | B |\n| --- | --- |\n| one | two |\n";
    expect(() => parseAboutMe(broken)).toThrow(/columns/i);
  });

  it("throws when there is no table at all", () => {
    expect(() => parseAboutMe("just prose, no pipes")).toThrow(/no table/i);
  });

  it("throws when a data row has fewer columns than the header", () => {
    const shortRow =
      "| Company | A | B | C | RU | EN |\n" +
      "| --- | --- | --- | --- | --- | --- |\n" +
      "| OnlyCompany | OnlyOneCell |\n";
    expect(() => parseAboutMe(shortRow)).toThrow(/fewer columns|first cell/i);
  });
});
