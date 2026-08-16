import type { Profile } from "../profile/types.ts";
import type { Job } from "./types.ts";

export interface FilterResult {
  kept: Job[];
  dropped: { job: Job; reason: string }[];
}

/** A pattern from config must never be interpretable as regex syntax. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The engineering rescue (fix round 1 on Task 22): a title that matches a
 * deny pattern is kept anyway if the title ALSO names an engineering role —
 * e.g. "Senior Frontend Engineer, Marketing Website" matches `marketing` but
 * is rescued by "Engineer". This is deliberately NOT a keep-list: the default
 * is still keep, the deny list still drives every exclusion, and this check
 * only ever REMOVES a drop that already happened — it can never cause one.
 * That direction is load-bearing. A keep-list requires every engineering
 * title to phrase itself in a way the list anticipated and fails silently
 * when it doesn't (see "Member of Technical Staff" in the module doc below);
 * this rescue only intervenes on a title the deny list already flagged, so
 * its failure mode is cheap and visible — a wrongly-rescued posting costs
 * about $0.10 of scoring, while a keep-list's failure mode is losing a job
 * she wanted. Do not invert this into a keep-list, and do not widen it to
 * run before the deny check.
 */
const ENGINEERING_RESCUE = /\b(engineer|engineering|developer|software|architect|programmer)\b/i;

/**
 * The role noun: everything before the first comma, parenthesis, or spaced
 * dash. A job title is conventionally "<what you are>, <what you work on>",
 * and the strict list below must read only the first half.
 *
 * Measured on the twenty-board corpus: 17 titles contain both a management
 * word and an engineering word, and they split cleanly along this line.
 * "Engineering Manager, Inference" is management; "Software Engineer, Fleet
 * Management", "Software Engineer, Ads Manager" and "Systems Software
 * Engineer, Management Plane" are individual-contributor engineering roles
 * where the management word names the product domain. A flat pattern would
 * drop all six of the latter — the exact failure this filter exists to avoid.
 *
 * The split deliberately does NOT break on a bare hyphen, only a spaced one:
 * "Full-Stack Engineering Manager" must keep its head intact, while
 * "Senior Analyst Engineer - Intelligence Management" must not.
 */
function titleHead(title: string): string {
  return title.split(/[,(]|\s[–—-]\s/)[0]!.trim();
}

/**
 * Excludes only KINDS OF WORK the owner has opted out of — never a skill.
 * A tool or language the owner's resume does not claim is simply a keyword
 * that lowers the coverage percentage and shows up in the missing list
 * (spec D-7, as amended for keyword coverage); it is not grounds to drop the
 * posting. Filtering on it here would hide postings on grounds nobody chose —
 * the same failure D-3 and D-7 both exist to prevent.
 *
 * The role filter (spec D-17) reads the job TITLE only, never the body: a
 * backend posting that mentions "partner with our sales team" is still a
 * backend posting, and reading the body would recreate the stop-word failure
 * D-8 was written to prevent, where a word appearing anywhere silently drops
 * a match. It runs keep-by-default: everything survives unless its title
 * matches an explicit, configured pattern naming a different profession. A
 * keep-list of engineering words was rejected for this because it silently
 * discards titles like "Member of Technical Staff" — see the profile.yaml
 * comment and Amendment 5 for the measurement behind that call. Per D-18 this
 * filter never reads skills or seniority — narrowing beyond profession is the
 * job of `screenFloor`, not of this list.
 *
 * Fix round 1 (Task 22): a deny-pattern hit is overridden — the posting is
 * kept — when the title also names an engineering role (see
 * `ENGINEERING_RESCUE` below for why this is safe and is not a keep-list).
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
    // Strict patterns are the kinds of work the owner ruled out by name, so
    // the engineering rescue must not reach them: "Engineering Manager" is
    // management however much of an engineering word it contains. They are
    // matched against the role noun only (see `titleHead`), which is what
    // keeps "Software Engineer, Fleet Management" out of their reach.
    const head = titleHead(job.title);
    const strictHit = profile.excludedRolesStrict.find((pattern) =>
      new RegExp(`\\b${escapeRegExp(pattern)}\\b`, "i").test(head),
    );
    if (strictHit !== undefined) {
      dropped.push({ job, reason: `role: ${strictHit}` });
      continue;
    }
    const roleHit = profile.excludedRoles.find((pattern) =>
      new RegExp(`\\b${escapeRegExp(pattern)}\\b`, "i").test(job.title),
    );
    if (roleHit !== undefined && !ENGINEERING_RESCUE.test(job.title)) {
      dropped.push({ job, reason: `role: ${roleHit}` });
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
