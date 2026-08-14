export type Lang = "ru" | "en";

export type Level = "expert" | "strong" | "working" | "basic" | "none";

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
  proficiency: Record<string, Level>;
  thresholds: { strong: number; watch: number };
  topN: number;
  maxJudge: number;
}
