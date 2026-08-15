export type Lang = "ru" | "en";

export interface ExperienceBullet {
  company: string;
  ru: string;
  en: string;
}

export interface Profile {
  bullets: ExperienceBullet[];
  target: string;
  stopWords: string[];
  excludedDepartments: string[];
  thresholds: { apply: number; close: number };
  topN: number;
  maxJudge: number;
}
