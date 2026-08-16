import { describe, expect, it } from "vitest";
import { createStageLogger } from "../../src/telegram/stageLog.ts";

describe("createStageLogger", () => {
  function collect() {
    const lines: string[] = [];
    return { lines, log: createStageLogger((l) => lines.push(l)) };
  }

  it("prints every advance of a counter — the regression this file exists for", () => {
    const { lines, log } = collect();
    for (let i = 1; i <= 4; i += 1) log(`Scoring postings… ${i}/4 · ~$${i * 0.1}`);
    expect(lines).toHaveLength(4);
    expect(lines[3]).toContain("4/4");
  });

  it("does not repeat a label emitted verbatim twice in a row", () => {
    const { lines, log } = collect();
    log("Fetching postings…");
    log("Fetching postings…");
    expect(lines).toEqual(["[search] Fetching postings…"]);
  });

  it("prints a label again when it reappears after a different one", () => {
    const { lines, log } = collect();
    log("A");
    log("B");
    log("A");
    expect(lines).toEqual(["[search] A", "[search] B", "[search] A"]);
  });

  it("prefixes every line so run output is greppable", () => {
    const { lines, log } = collect();
    log("Screening 1590 postings…");
    expect(lines[0]).toBe("[search] Screening 1590 postings…");
  });
});
