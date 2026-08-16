import type { Profile } from "../profile/types.ts";
import type { Band, Coverage, Job, ScoredJob } from "./types.ts";

export interface RankResult {
  sent: ScoredJob[];
  belowCount: number;
  /** Task 23: every posting that got a coverage result this run, each
   * carrying its band — including "below" — in the order it was scored.
   * `sent` remains the band-filtered, budget-capped subset delivery already
   * depends on; this is the full record for persistence. */
  banded: ScoredJob[];
}

export function rank(
  scored: { job: Job; coverage: Coverage }[],
  profile: Profile,
): RankResult {
  const { apply, close } = profile.thresholds;

  const banded: ScoredJob[] = scored.map(({ job, coverage }) => ({
    job,
    coverage,
    band: (coverage.percent >= apply
      ? "apply"
      : coverage.percent >= close
        ? "close"
        : "below") as Band,
  }));

  const sendable = banded
    .filter((s) => s.band !== "below")
    .sort((a, b) => b.coverage.percent - a.coverage.percent);

  return {
    sent: sendable.slice(0, profile.topN),
    belowCount: banded.filter((s) => s.band === "below").length,
    banded,
  };
}
