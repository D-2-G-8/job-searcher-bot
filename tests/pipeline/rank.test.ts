import { describe, expect, it } from "vitest";
import { rank } from "../../src/pipeline/rank.ts";
import type { Coverage, Job } from "../../src/pipeline/types.ts";
import type { Profile } from "../../src/profile/types.ts";

const profile = {
  bullets: [],
  target: "t",
  stopWords: [],
  excludedDepartments: [],
  thresholds: { apply: 95, close: 80 },
  topN: 3,
  maxJudge: 30,
} as unknown as Profile;

function entry(id: string, percent: number) {
  const job = { id, title: id, url: `https://example.com/${id}` } as Job;
  const coverage = { required: [], matched: [], missing: [], percent } as Coverage;
  return { job, coverage };
}

describe("rank", () => {
  it("bands at the configured thresholds", () => {
    const { sent } = rank([entry("a", 96), entry("b", 85), entry("c", 40)], profile);
    expect(sent.map((s) => [s.job.id, s.band])).toEqual([
      ["a", "apply"],
      ["b", "close"],
    ]);
  });

  it("treats a percentage exactly on a threshold as inside that band", () => {
    const { sent } = rank([entry("a", 95), entry("b", 80)], profile);
    expect(sent.map((s) => s.band)).toEqual(["apply", "close"]);
  });

  it("counts below-band postings without sending them", () => {
    const { sent, belowCount } = rank([entry("a", 96), entry("b", 10), entry("c", 5)], profile);
    expect(sent).toHaveLength(1);
    expect(belowCount).toBe(2);
  });

  it("sorts by coverage descending", () => {
    const { sent } = rank([entry("a", 82), entry("b", 99), entry("c", 90)], profile);
    expect(sent.map((s) => s.job.id)).toEqual(["b", "c", "a"]);
  });

  it("caps the sent list at topN", () => {
    const { sent } = rank(
      [entry("a", 99), entry("b", 98), entry("c", 97), entry("d", 96)],
      profile,
    );
    expect(sent).toHaveLength(3);
  });

  it("returns an empty result without throwing when nothing was scored", () => {
    expect(rank([], profile)).toEqual({ sent: [], belowCount: 0, banded: [] });
  });

  it("returns every scored posting in banded, including below-band ones and ones dropped from sent by topN (Task 23)", () => {
    const { banded } = rank(
      [entry("a", 99), entry("b", 98), entry("c", 97), entry("d", 96), entry("e", 10)],
      profile,
    );
    // topN is 3, so "d" is cut from `sent` and "e" never clears the bar —
    // both must still appear in `banded`, each carrying its own band.
    expect(banded.map((s) => [s.job.id, s.band])).toEqual([
      ["a", "apply"],
      ["b", "apply"],
      ["c", "apply"],
      ["d", "apply"],
      ["e", "below"],
    ]);
  });
});
