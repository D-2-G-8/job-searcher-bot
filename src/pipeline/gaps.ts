import { canonical } from "../keywords/canonical.ts";
import type { Coverage } from "./types.ts";

export interface Gap {
  keyword: string;
  postings: number;
}

/**
 * Spec D-11: across everything scored this run, how many postings demanded each
 * keyword the resume does not cover. This is the owner's to-do list — for
 * `keywords.yaml` and for the resume itself, which are the same list because the
 * inventory is a claim about the resume.
 *
 * Per D-12 this only reports. Nothing here writes to the inventory.
 */
export function aggregateGaps(coverages: Coverage[]): Gap[] {
  const counts = new Map<string, { keyword: string; postings: number }>();

  for (const coverage of coverages) {
    // Once per posting, however often that posting repeats the term.
    const seenHere = new Set<string>();
    for (const term of coverage.missing) {
      const key = canonical(term);
      if (key === "" || seenHere.has(key)) continue;
      seenHere.add(key);

      const existing = counts.get(key);
      if (existing === undefined) counts.set(key, { keyword: term, postings: 1 });
      else existing.postings += 1;
    }
  }

  return [...counts.values()].sort((a, b) => b.postings - a.postings);
}
