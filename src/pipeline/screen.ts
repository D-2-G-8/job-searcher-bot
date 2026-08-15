import { canonical } from "../keywords/canonical.ts";
import type { KeywordInventory } from "../keywords/types.ts";
import type { Job } from "./types.ts";

export interface ScreenResult {
  job: Job;
  inventoryHits: string[];
}

/**
 * Deterministic pre-filter (spec D-10). No model call: a posting the owner
 * covers at 95% necessarily shares most of its required vocabulary with her
 * inventory, so a posting carrying almost none of it cannot clear the bar.
 */
export function screen(
  jobs: Job[],
  inventory: KeywordInventory,
  floor: number,
): ScreenResult[] {
  const results: ScreenResult[] = [];
  const maxPhraseWords = longestKeywordWords(inventory);

  for (const job of jobs) {
    // Tokenise once per posting, then look every token up. Scanning the text
    // once per keyword would be O(text x inventory) and would also have to
    // re-solve word boundaries for each pattern.
    const tokens = tokenise(job.text, maxPhraseWords);
    const hits = new Set<string>();

    for (const gram of tokens) {
      const keyword = inventory.canonicalIndex.get(gram);
      if (keyword !== undefined) hits.add(keyword);
    }

    if (hits.size >= floor) {
      results.push({ job, inventoryHits: [...hits] });
    }
  }

  return results.sort((a, b) => b.inventoryHits.length - a.inventoryHits.length);
}

/**
 * The widest word-window worth generating: the word count of the inventory's
 * longest keyword. Hardcoding this (the previous design used a fixed 4) has
 * zero margin — a keyword added to `config/keywords.yaml` with more words than
 * the constant would silently stop matching, with nothing to catch it. Deriving
 * it from the inventory means the window always covers every keyword that
 * exists, including ones added after this code was written.
 */
function longestKeywordWords(inventory: KeywordInventory): number {
  let max = 1;
  for (const keyword of inventory.all) {
    const words = keyword.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).length;
    if (words > max) max = words;
  }
  return max;
}

/**
 * Every 1..maxPhraseWords word window of the text, in canonical form, so a
 * multi-word keyword like "workflow orchestration" can be found. Splitting on
 * non-alphanumerics gives the word boundaries: "Kafkaesque" tokenises as one
 * word and cannot match "Kafka".
 */
function tokenise(text: string, maxPhraseWords: number): Set<string> {
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const grams = new Set<string>();
  for (let i = 0; i < words.length; i += 1) {
    for (let n = 1; n <= maxPhraseWords && i + n <= words.length; n += 1) {
      grams.add(canonical(words.slice(i, i + n).join(" ")));
    }
  }
  return grams;
}
