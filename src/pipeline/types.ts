import type { Lang } from "../profile/types.ts";

export type LocationTag = "remote" | "usa" | "portugal" | "europe-onsite" | "other";

export type Tier = "strong" | "watch" | "below";

export interface Job {
  id: string;
  sourceId: string;
  title: string;
  company: string;
  location: string;
  locationTags: LocationTag[];
  url: string;
  text: string;
  language: Lang;
  departments: string[];
  updatedAt: string;
}

export type Band = "apply" | "close" | "below";

export interface Coverage {
  /** The posting's required keywords, as the posting phrased them, de-duplicated. */
  required: string[];
  matched: { required: string; creditedTo: string }[];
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
  alreadySent: number;
  screened: number;
  judged: number;
  unscored: number;
  below: number;
  sourceErrors: string[];
}
