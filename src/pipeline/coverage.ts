import { canonical } from "../keywords/canonical.ts";
import type { KeywordInventory } from "../keywords/types.ts";
import type { Coverage } from "./types.ts";

export function computeCoverage(
  required: string[],
  inventory: KeywordInventory,
): Coverage {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const term of required) {
    const key = canonical(term);
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    unique.push(term);
  }

  const matched: { required: string; creditedTo: string; via: "exact" | "model" }[] = [];
  const missing: string[] = [];

  for (const term of unique) {
    const creditedTo = inventory.canonicalIndex.get(canonical(term));
    if (creditedTo === undefined) missing.push(term);
    else matched.push({ required: term, creditedTo, via: "exact" });
  }

  return {
    required: unique,
    matched,
    missing,
    percent: unique.length === 0 ? 0 : Math.round((matched.length / unique.length) * 100),
  };
}

/**
 * Folds model-adjudicated credits (Task 16, spec D-1b) into coverage already
 * computed by exact matching. Only terms still in `missing` can be credited —
 * a credit for a term that is not missing (already matched, or never
 * required) is ignored rather than trusted. The percentage is recomputed from
 * the new match count over the unchanged requirement count, not adjusted in
 * place, so it stays correct regardless of how many credits arrive or in what
 * order.
 */
export function applyAdjudication(
  coverage: Coverage,
  credits: Map<string, string>,
): Coverage {
  const stillMissing: string[] = [];
  const matched = [...coverage.matched];

  for (const term of coverage.missing) {
    const creditedTo = credits.get(term);
    if (creditedTo === undefined) stillMissing.push(term);
    else matched.push({ required: term, creditedTo, via: "model" });
  }

  return {
    required: coverage.required,
    matched,
    missing: stillMissing,
    percent:
      coverage.required.length === 0
        ? 0
        : Math.round((matched.length / coverage.required.length) * 100),
  };
}
