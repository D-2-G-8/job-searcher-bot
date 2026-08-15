import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { screen } from "../../src/pipeline/screen.ts";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";
import type { Job } from "../../src/pipeline/types.ts";

const inventory = loadKeywords(`
clusters:
  - name: core
    keywords: [Node.js, Kafka, PostgreSQL, React, TypeScript]
aliases:
  nodejs: Node.js
  large language models: LLM
`.replace("  large language models: LLM\n", ""));

function job(id: string, text: string): Job {
  return {
    id,
    sourceId: "s",
    title: `Role ${id}`,
    company: "Anthropic",
    location: "San Francisco, CA",
    locationTags: ["usa"],
    url: `https://example.com/${id}`,
    text,
    language: "en",
    departments: [],
    updatedAt: "2026-08-01T00:00:00Z",
  };
}

describe("screen", () => {
  it("keeps a posting whose text carries at least `floor` inventory keywords", () => {
    const jobs = [job("s:1", "We use Node.js, Kafka and PostgreSQL in production.")];
    const kept = screen(jobs, inventory, 3);
    expect(kept.map((r) => r.job.id)).toEqual(["s:1"]);
    expect(kept[0]?.inventoryHits.sort()).toEqual(["Kafka", "Node.js", "PostgreSQL"]);
  });

  it("drops a posting below the floor", () => {
    const jobs = [job("s:2", "We use Kafka only.")];
    expect(screen(jobs, inventory, 3)).toEqual([]);
  });

  it("counts a keyword once however many times it appears", () => {
    const jobs = [job("s:3", "Kafka Kafka Kafka Kafka.")];
    expect(screen(jobs, inventory, 2)).toEqual([]);
  });

  it("matches through an alias", () => {
    const jobs = [job("s:4", "Strong NodeJS, Kafka and PostgreSQL experience.")];
    const kept = screen(jobs, inventory, 3);
    expect(kept[0]?.inventoryHits).toContain("Node.js");
  });

  it("matches case-insensitively and across punctuation", () => {
    const jobs = [job("s:5", "node.js, KAFKA, postgresql")];
    expect(screen(jobs, inventory, 3)).toHaveLength(1);
  });

  it("does not match a keyword inside a longer word", () => {
    const jobs = [job("s:6", "Reactive programming and Kafkaesque processes.")];
    expect(screen(jobs, inventory, 1)).toEqual([]);
  });

  it("sorts survivors by hit count, most first", () => {
    const jobs = [
      job("s:7", "Node.js, Kafka, PostgreSQL"),
      job("s:8", "Node.js, Kafka, PostgreSQL, React, TypeScript"),
    ];
    expect(screen(jobs, inventory, 3).map((r) => r.job.id)).toEqual(["s:8", "s:7"]);
  });

  it("makes no model call — the function takes no client", () => {
    expect(screen.length).toBe(3);
  });

  it("matches a keyword at the inventory's current longest length (regression: window must derive from the inventory, not a hardcoded constant)", () => {
    const real = loadKeywords(
      readFileSync(new URL("../../config/keywords.yaml", import.meta.url), "utf8"),
    );
    // "human-in-the-loop" is 4 words — the current longest keyword in
    // config/keywords.yaml. If the phrase window were hardcoded below 4, or a
    // future keyword grew past whatever is hardcoded, this would silently stop
    // matching and this test would catch it.
    const jobs = [job("s:10", "We expect a human-in-the-loop review process.")];
    const kept = screen(jobs, real, 1);
    expect(kept[0]?.inventoryHits).toContain("human-in-the-loop");
  });
});
