import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { inventoryFingerprint, loadKeywords } from "../../src/keywords/loadKeywords.ts";

const real = readFileSync(new URL("../../config/keywords.yaml", import.meta.url), "utf8");

describe("loadKeywords", () => {
  it("loads every cluster from the real inventory", () => {
    const inv = loadKeywords(real);
    expect(inv.clusters.length).toBe(12);
    expect(inv.clusters.map((c) => c.name)).toContain("reliability");
    // Added 2026-08-16 at the owner's instruction; see the comment in
    // keywords.yaml for the miss that prompted it.
    expect(inv.clusters.map((c) => c.name)).toContain("infrastructure");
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

describe("inventoryFingerprint", () => {
  it("is deterministic for the same inventory", () => {
    const inv = loadKeywords(real);
    expect(inventoryFingerprint(inv)).toBe(inventoryFingerprint(loadKeywords(real)));
  });

  it("is unchanged by a comment or whitespace edit to the source file", () => {
    const commented = `# just a comment, changes nothing\n\n${real}\n\n# trailing comment too\n`;
    expect(inventoryFingerprint(loadKeywords(commented))).toBe(inventoryFingerprint(loadKeywords(real)));
  });

  it("changes when a keyword is added", () => {
    const withExtra = `
clusters:
  - name: core
    keywords: [Kafka, PostgreSQL]
aliases: {}
`;
    const original = `
clusters:
  - name: core
    keywords: [Kafka]
aliases: {}
`;
    expect(inventoryFingerprint(loadKeywords(withExtra))).not.toBe(
      inventoryFingerprint(loadKeywords(original)),
    );
  });

  it("changes when an alias is added", () => {
    const withoutAlias = `
clusters:
  - name: core
    keywords: [Kafka]
aliases: {}
`;
    const withAlias = `
clusters:
  - name: core
    keywords: [Kafka]
aliases:
  kafka-streams: Kafka
`;
    expect(inventoryFingerprint(loadKeywords(withAlias))).not.toBe(
      inventoryFingerprint(loadKeywords(withoutAlias)),
    );
  });
});
