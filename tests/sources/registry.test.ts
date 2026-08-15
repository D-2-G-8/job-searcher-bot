import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadSources } from "../../src/sources/registry.ts";

const CONFIG_PATH = new URL("../../config/sources.yaml", import.meta.url);

describe("loadSources", () => {
  it("loads all twenty configured sources", () => {
    const sources = loadSources(readFileSync(CONFIG_PATH, "utf8"));
    expect(sources).toHaveLength(20);
    for (const source of sources) {
      expect(source.id).not.toBe("");
      expect(source.company).not.toBe("");
      expect([1, 2]).toContain(source.escapeDepth);
      expect(typeof source.fetch).toBe("function");
    }
  });

  it("dispatches greenhouse and ashby sources to the right escaping depth", () => {
    const sources = loadSources(readFileSync(CONFIG_PATH, "utf8"));
    const anthropic = sources.find((s) => s.id === "anthropic");
    const mechanize = sources.find((s) => s.id === "mechanize");
    expect(anthropic?.escapeDepth).toBe(2);
    expect(mechanize?.escapeDepth).toBe(1);
  });

  it("throws loudly on an unknown source type instead of skipping it", () => {
    const yaml = `
sources:
  - { id: mystery, company: Mystery Co, type: lever, board: mystery }
`;
    expect(() => loadSources(yaml)).toThrow();
  });
});
