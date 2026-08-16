import type { Lang } from "../profile/types.ts";
import type { UsageTotals } from "../usage/meter.ts";
import type { Gap } from "./gaps.ts";

export type LocationTag = "remote" | "usa" | "portugal" | "europe-onsite" | "other";

export interface Job {
  id: string;
  sourceId: string;
  title: string;
  company: string;
  location: string;
  locationTags: LocationTag[];
  url: string;
  text: string;
  /** Spec D-5. Computed and stored, but nothing downstream reads it yet — see detectLanguage.ts. */
  language: Lang;
  departments: string[];
  updatedAt: string;
}

export type Band = "apply" | "close" | "below";

export interface Coverage {
  /** The posting's required keywords, as the posting phrased them, de-duplicated. */
  required: string[];
  /** `via: "exact"` came from the keyword index; `"model"` from adjudication (D-1c). */
  matched: { required: string; creditedTo: string; via: "exact" | "model" }[];
  missing: string[];
  /** matched / required, 0-100, rounded. 0 when there are no requirements. */
  percent: number;
}

export interface ScoredJob {
  job: Job;
  coverage: Coverage;
  band: Band;
}

export interface RunSummary {
  fetched: number;
  filtered: number;
  /** How many of `fetched` the role filter dropped for naming a different
   * profession (spec D-17, D-20). Counted, never silent. */
  droppedForRole: number;
  /** Up to ten titles the role filter most recently dropped, so `/status` can
   * make an over-broad pattern discoverable by reading (spec D-20). */
  droppedRoleTitles: string[];
  alreadySent: number;
  /** How many postings passed the vocabulary screen (D-10), before the budget cap. */
  screened: number;
  /** How many of `screened` were already scored against the current inventory fingerprint. */
  alreadyScored: number;
  /** How many of `eligible` (screened minus already-scored) were dropped for the per-run budget cap rather than scored. */
  droppedForBudget: number;
  judged: number;
  unscored: number;
  below: number;
  sourceErrors: string[];
  /** Deduplicated model-call failure messages (extraction or adjudication), mirroring sourceErrors. */
  modelErrors: string[];
  /** Tokens spent and estimated cost across every model call this run made. */
  usage: UsageTotals;
}

/**
 * Task 23: the entire product of a run's spend, kept on disk so it is never
 * discarded when the cards are sent. One line per run in the JSONL file this
 * is written to (see store/runLog.ts).
 */
export interface RunLogEntry {
  startedAt: string;
  finishedAt: string;
  /**
   * Task 24: which path produced this run — the paid API (Telegram
   * `/search`) or the subscription path (`/scan` + `scripts/finish-run.ts`,
   * Claude Code tokens, `usage.costUsd` always 0). Optional so entries
   * written before this field existed still parse; every entry written by
   * either current path sets it explicitly, in `buildRunLogEntry` (bot.ts)
   * and in `scripts/finish-run.ts`. Unrelated to `Coverage.matched[].via`
   * ("exact" | "model"), which is about how one keyword was credited, not
   * which path ran the whole search.
   */
  via?: "api" | "subscription";
  summary: RunSummary;
  usage: UsageTotals;
  /** EVERY posting that got a coverage result this run, not only the ones sent. */
  results: {
    jobId: string;
    title: string;
    company: string;
    url: string;
    location: string;
    band: Band;
    /** Persisted whole — required, matched[].via and all — so the owner can
     * audit what the model treated as a required keyword without spending
     * again to re-derive it. */
    coverage: Coverage;
  }[];
  gaps: Gap[];
}
