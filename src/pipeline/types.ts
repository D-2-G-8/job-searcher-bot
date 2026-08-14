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

export interface Breakdown {
  stack: number;
  domain: number;
  seniority: number;
  roleType: number;
  location: number;
}

export interface Verdict {
  score: number;
  breakdown: Breakdown;
  quotes: string[];
  matchedBullets: string[];
  missing: string;
}

export interface ScoredJob {
  job: Job;
  verdict: Verdict;
  tier: Tier;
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
