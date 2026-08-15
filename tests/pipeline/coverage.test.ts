import { describe, expect, it } from "vitest";
import { computeCoverage } from "../../src/pipeline/coverage.ts";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";

const inventory = loadKeywords(`
clusters:
  - name: core
    keywords: [Node.js, Kafka, PostgreSQL, LLM, tech lead]
aliases:
  large language models: LLM
  technical lead: tech lead
`);

describe("computeCoverage", () => {
  it("credits an exact match", () => {
    const c = computeCoverage(["Kafka"], inventory);
    expect(c.percent).toBe(100);
    expect(c.matched).toEqual([{ required: "Kafka", creditedTo: "Kafka" }]);
    expect(c.missing).toEqual([]);
  });

  it("credits a match that differs only in spelling", () => {
    expect(computeCoverage(["node.js"], inventory).percent).toBe(100);
  });

  it("credits a match through an alias, naming the inventory keyword", () => {
    const c = computeCoverage(["large language models"], inventory);
    expect(c.matched[0]).toEqual({
      required: "large language models",
      creditedTo: "LLM",
    });
  });

  it("reports an uncovered requirement as missing", () => {
    const c = computeCoverage(["Kafka", "Rust"], inventory);
    expect(c.missing).toEqual(["Rust"]);
    expect(c.percent).toBe(50);
  });

  it("rounds the percentage to a whole number", () => {
    const c = computeCoverage(["Kafka", "Rust", "Go"], inventory);
    expect(c.percent).toBe(33);
  });

  it("counts a requirement once when the posting repeats it", () => {
    const c = computeCoverage(["Kafka", "kafka"], inventory);
    expect(c.required).toHaveLength(1);
    expect(c.percent).toBe(100);
  });

  it("returns 0 rather than dividing by zero on an empty requirement list", () => {
    expect(computeCoverage([], inventory)).toEqual({
      required: [],
      matched: [],
      missing: [],
      percent: 0,
    });
  });
});
