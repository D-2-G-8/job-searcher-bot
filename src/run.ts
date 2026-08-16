import { hardFilter } from "./pipeline/hardFilter.ts";
import { normalize } from "./pipeline/normalize.ts";
import { rank } from "./pipeline/rank.ts";
import { screen } from "./pipeline/screen.ts";
import { scoreOne as defaultScoreOne } from "./pipeline/score.ts";
import { aggregateGaps, type Gap } from "./pipeline/gaps.ts";
import { inventoryFingerprint } from "./keywords/loadKeywords.ts";
import { createUsageMeter } from "./usage/meter.ts";
import { formatUsageShort } from "./telegram/format.ts";
import type { MessagesClient } from "./pipeline/extract.ts";
import type { Coverage, Job, RunSummary, ScoredJob } from "./pipeline/types.ts";
import type { KeywordInventory } from "./keywords/types.ts";
import type { Profile } from "./profile/types.ts";
import type { JobSource } from "./sources/types.ts";
import type { SeenStore } from "./store/seen.ts";

const SCORE_CONCURRENCY = 4;

export interface RunDeps {
  sources: JobSource[];
  profile: Profile;
  inventory: KeywordInventory;
  store: SeenStore;
  client: MessagesClient;
  screenFloor?: number;
  scoreFn?: typeof defaultScoreOne;
}

export interface RunOptions {
  includeSeen: boolean;
  onStage: (label: string) => void;
}

export interface RunOutcome {
  sent: ScoredJob[];
  /** Task 23: every posting that got a coverage result this run, each
   * carrying its band — including "below" — so the caller can persist the
   * full record rather than only what cleared the bar. */
  scored: ScoredJob[];
  summary: RunSummary;
  gaps: Gap[];
}

export async function runSearch(deps: RunDeps, opts: RunOptions): Promise<RunOutcome> {
  const scoreFn = deps.scoreFn ?? defaultScoreOne;
  const sourceErrors: string[] = [];
  const meter = createUsageMeter();

  opts.onStage("Fetching postings…");
  const all: Job[] = [];
  for (const source of deps.sources) {
    try {
      const raws = await source.fetch();
      all.push(...raws.map((r) => normalize(r, source)));
    } catch (error) {
      sourceErrors.push(`${source.id}: ${(error as Error).message}`);
    }
  }

  opts.onStage(`Filtering ${all.length} postings…`);
  const { kept, dropped } = hardFilter(all, deps.profile);
  const roleDrops = dropped.filter((d) => d.reason.startsWith("role: "));
  const droppedForRole = roleDrops.length;
  const droppedRoleTitles = roleDrops.slice(0, 10).map((d) => d.job.title);

  const fresh = opts.includeSeen ? kept : deps.store.filterNew(kept);
  const alreadySent = kept.length - fresh.length;

  opts.onStage(`Screening ${fresh.length} postings…`);
  const screened = screen(fresh, deps.inventory, deps.screenFloor ?? deps.profile.screenFloor);

  // A posting already scored against the current keyword inventory would just
  // re-derive the same answer for the same model spend — drop it before the
  // budget cap so the cap is spent on postings that still need judging.
  // `/search all` means "show me the current top matches regardless of
  // history", so it ignores this record exactly as it ignores the sent
  // record above.
  const fingerprint = inventoryFingerprint(deps.inventory);
  const notYetScored = opts.includeSeen
    ? screened.map((s) => s.job)
    : deps.store.filterUnscored(
        screened.map((s) => s.job),
        fingerprint,
      );
  const notYetScoredIds = new Set(notYetScored.map((j) => j.id));
  const eligible = screened.filter((s) => notYetScoredIds.has(s.job.id));
  const alreadyScored = screened.length - eligible.length;

  // The spec's Error handling section requires the budget cap to be reported,
  // not silently applied: anything past `maxJudge` is dropped for cost, and
  // the owner needs the count to know whether raising the cap is worth it.
  const candidates = eligible.slice(0, deps.profile.maxJudge);
  const droppedForBudget = eligible.length - candidates.length;

  opts.onStage(`Scoring ${candidates.length} postings…`);
  const scored: { job: Job; coverage: Coverage }[] = [];
  const modelErrors = new Set<string>();
  let unscored = 0;
  let done = 0;
  let next = 0;

  async function worker(): Promise<void> {
    while (next < candidates.length) {
      const candidate = candidates[next++]!;
      const coverage = await scoreFn(
        deps.client,
        candidate.job,
        deps.inventory,
        (message) => modelErrors.add(message),
        meter,
      );
      if (coverage === null) unscored += 1;
      else scored.push({ job: candidate.job, coverage });
      done += 1;
      opts.onStage(
        `Scoring postings… ${done}/${candidates.length} · ${formatUsageShort(meter.totals())}`,
      );
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(SCORE_CONCURRENCY, candidates.length) }, worker),
  );

  // Every posting that came back with an actual coverage result — including
  // ones below the band — was genuinely scored; re-scoring it next run would
  // spend the same model calls for the same answer. A `null` result is
  // unknown, not done, and must stay eligible so it gets retried.
  deps.store.markScored(
    scored.map((s) => s.job),
    fingerprint,
  );

  const { sent, belowCount, banded } = rank(scored, deps.profile);

  return {
    sent,
    scored: banded,
    // D-11: gaps come from everything scored, not only what cleared the bar.
    // A posting at 10% is the richest source of "what am I missing" there is.
    gaps: aggregateGaps(scored.map((s) => s.coverage)),
    summary: {
      fetched: all.length,
      filtered: kept.length,
      droppedForRole,
      droppedRoleTitles,
      alreadySent,
      screened: screened.length,
      alreadyScored,
      droppedForBudget,
      judged: scored.length,
      unscored,
      below: belowCount,
      sourceErrors,
      modelErrors: [...modelErrors],
      usage: meter.totals(),
    },
  };
}
