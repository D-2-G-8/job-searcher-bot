import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";

const real = readFileSync(new URL("../../config/keywords.yaml", import.meta.url), "utf8");

describe("loadKeywords", () => {
  it("loads every cluster from the real inventory", () => {
    const inv = loadKeywords(real);
    expect(inv.clusters.length).toBe(11);
    expect(inv.clusters.map((c) => c.name)).toContain("reliability");
  });

  it("flattens every keyword into `all` without duplicates", () => {
    const inv = loadKeywords(real);
    expect(new Set(inv.all).size).toBe(inv.all.length);
    expect(inv.all).toContain("Kafka");
    expect(inv.all).toContain("PGVector");
  });

  it("indexes each keyword by its canonical form", () => {
    const inv = loadKeywords(real);
    expect(inv.canonicalIndex.get("nodejs")).toBe("Node.js");
    expect(inv.canonicalIndex.get("postgresql")).toBe("PostgreSQL");
  });

  it("indexes aliases to the keyword they credit", () => {
    const inv = loadKeywords(real);
    expect(inv.canonicalIndex.get("largelanguagemodels")).toBe("LLM");
    expect(inv.canonicalIndex.get("retrievalaugmentedgeneration")).toBe("RAG");
  });

  it("rejects an alias whose target is not a real keyword", () => {
    const bad = `
clusters:
  - name: a
    keywords: [Kafka]
aliases:
  streaming: Pulsar
`;
    expect(() => loadKeywords(bad)).toThrow(/Pulsar/);
  });

  it("rejects a file with no clusters", () => {
    expect(() => loadKeywords("clusters: []\naliases: {}\n")).toThrow(/cluster/i);
  });

  it("rejects an alias whose canonical form hijacks a different keyword", () => {
    const bad = `
clusters:
  - name: a
    keywords: [Kafka, PostgreSQL]
aliases:
  kafka: PostgreSQL
`;
    expect(() => loadKeywords(bad)).toThrow(/hijack/);
    expect(() => loadKeywords(bad)).toThrow(/Kafka/);
    expect(() => loadKeywords(bad)).toThrow(/PostgreSQL/);
  });
});
