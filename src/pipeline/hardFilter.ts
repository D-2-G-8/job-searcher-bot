import type { Profile } from "../profile/types.ts";
import type { Job } from "./types.ts";

export interface FilterResult {
  kept: Job[];
  dropped: { job: Job; reason: string }[];
}

/**
 * Excludes only KINDS OF WORK the owner has opted out of — never a skill.
 * A tool or language the owner knows less well is scored down by the rubric
 * (spec D-7); adding a proficiency check here would silently hide postings.
 */
export function hardFilter(jobs: Job[], profile: Profile): FilterResult {
  const kept: Job[] = [];
  const dropped: { job: Job; reason: string }[] = [];
  const excluded = new Set(profile.excludedDepartments.map((d) => d.toLowerCase()));

  for (const job of jobs) {
    const badDepartment = job.departments.find((d) => excluded.has(d.toLowerCase()));
    if (badDepartment !== undefined) {
      dropped.push({ job, reason: `department: ${badDepartment}` });
      continue;
    }
    const haystack = `${job.title}\n${job.text}`.toLowerCase();
    const stopWord = profile.stopWords.find((w) => haystack.includes(w.toLowerCase()));
    if (stopWord !== undefined) {
      dropped.push({ job, reason: `stop-word: ${stopWord}` });
      continue;
    }
    kept.push(job);
  }

  return { kept, dropped };
}
