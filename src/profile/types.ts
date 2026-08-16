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
  /** Titles naming a different profession (spec D-17). Matched against the
   * job TITLE only, case-insensitively, on word boundaries. Keep-by-default:
   * a title survives unless it hits one of these patterns explicitly. */
  excludedRoles: string[];
  /** Patterns the engineering rescue may NOT override, matched against the role noun only. */
  excludedRolesStrict: string[];
  /** How many inventory keywords a posting must hit before it is worth
   * scoring (spec Amendment 5). The owner's cost-tuning knob. */
  screenFloor: number;
  thresholds: { apply: number; close: number };
  topN: number;
  maxJudge: number;
  /** Which language resume-wording suggestions are written in (spec D-5). */
  language: Lang;
}
