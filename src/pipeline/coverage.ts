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

  const matched: { required: string; creditedTo: string }[] = [];
  const missing: string[] = [];

  for (const term of unique) {
    const creditedTo = inventory.canonicalIndex.get(canonical(term));
    if (creditedTo === undefined) missing.push(term);
    else matched.push({ required: term, creditedTo });
  }

  return {
    required: unique,
    matched,
    missing,
    percent: unique.length === 0 ? 0 : Math.round((matched.length / unique.length) * 100),
  };
}
