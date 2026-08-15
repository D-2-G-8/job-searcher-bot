export type Lang = "ru" | "en";

export interface ExperienceBullet {
  company: string;
  ru: string;
  en: string;
}

export interface Profile {
  /** Nothing in the pipeline reads this today — kept for a future scoring stage. */
  bullets: ExperienceBullet[];
  /** Nothing in the pipeline reads this today — kept for a future scoring stage. */
  target: string;
  stopWords: string[];
  excludedDepartments: string[];
  thresholds: { apply: number; close: number };
  topN: number;
  maxJudge: number;
  /** Which language resume-wording suggestions are written in (spec D-5). */
  language: Lang;
}
