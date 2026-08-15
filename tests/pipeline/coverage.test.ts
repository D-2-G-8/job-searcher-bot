import { describe, expect, it } from "vitest";
import { applyAdjudication, computeCoverage } from "../../src/pipeline/coverage.ts";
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
    expect(c.matched).toEqual([{ required: "Kafka", creditedTo: "Kafka", via: "exact" }]);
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
      via: "exact",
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

describe("applyAdjudication", () => {
  it("moves an adjudicated term from missing to matched and marks it inferred", () => {
    const base = computeCoverage(["Kafka", "LLM-native"], inventory);
    const after = applyAdjudication(base, new Map([["LLM-native", "LLM"]]));
    expect(after.missing).toEqual([]);
    expect(after.matched).toContainEqual({
      required: "LLM-native",
      creditedTo: "LLM",
      via: "model",
    });
    expect(after.percent).toBe(100);
  });

  it("keeps exact matches marked exact", () => {
    const after = applyAdjudication(computeCoverage(["Kafka"], inventory), new Map());
    expect(after.matched[0]?.via).toBe("exact");
  });

  it("ignores a credit for a term that is not missing", () => {
    const base = computeCoverage(["Kafka"], inventory);
    const after = applyAdjudication(base, new Map([["Redis", "Kafka"]]));
    expect(after).toEqual(base);
  });

  it("recomputes the percentage from the new match count", () => {
    const base = computeCoverage(["Kafka", "a", "b", "c"], inventory);
    expect(base.percent).toBe(25);
    expect(applyAdjudication(base, new Map([["a", "Kafka"]])).percent).toBe(50);
  });
});
