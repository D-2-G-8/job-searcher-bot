import type { Lang } from "../profile/types.ts";
import type { UsageTotals } from "../usage/meter.ts";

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
