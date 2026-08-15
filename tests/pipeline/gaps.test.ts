import { describe, expect, it } from "vitest";
import { aggregateGaps } from "../../src/pipeline/gaps.ts";
import type { Coverage } from "../../src/pipeline/types.ts";

function cov(missing: string[]): Coverage {
  return { required: missing, matched: [], missing, percent: 0 };
}

describe("aggregateGaps", () => {
  it("counts how many postings demanded each uncovered keyword", () => {
    const gaps = aggregateGaps([cov(["Rust", "Go"]), cov(["Rust"]), cov(["Rust", "Go"])]);
    expect(gaps).toEqual([
      { keyword: "Rust", postings: 3 },
      { keyword: "Go", postings: 2 },
    ]);
  });

  it("sorts by posting count, most demanded first", () => {
    const gaps = aggregateGaps([cov(["a"]), cov(["b"]), cov(["b"])]);
    expect(gaps[0]).toEqual({ keyword: "b", postings: 2 });
  });

  it("counts a keyword once per posting however often that posting repeats it", () => {
    expect(aggregateGaps([cov(["Rust", "Rust"])])).toEqual([{ keyword: "Rust", postings: 1 }]);
  });

  it("treats spellings of the same term as one gap and reports the first spelling seen", () => {
    const gaps = aggregateGaps([cov(["Node.js"]), cov(["node js"])]);
    expect(gaps).toEqual([{ keyword: "Node.js", postings: 2 }]);
  });

  it("returns an empty list when nothing was missing", () => {
    expect(aggregateGaps([cov([])])).toEqual([]);
  });

  it("returns an empty list for no coverages at all", () => {
    expect(aggregateGaps([])).toEqual([]);
  });
});
