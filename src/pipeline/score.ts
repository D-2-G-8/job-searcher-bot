import { adjudicateUnmatched } from "./adjudicate.ts";
import { applyAdjudication, computeCoverage } from "./coverage.ts";
import { extractRequirements, type MessagesClient } from "./extract.ts";
import type { KeywordInventory } from "../keywords/types.ts";
import type { Coverage, Job } from "./types.ts";
import type { UsageMeter } from "../usage/meter.ts";

/**
 * The per-posting chain: extract what the posting requires, cover it against the
 * inventory by exact match, then ask the model only about what the index missed.
 *
 * Returns null when extraction failed. An empty coverage would read as a real
 * verdict — "this posting requires nothing and you cover none of it" — so the
 * caller must be able to tell "unknown" from "zero".
 */
export async function scoreOne(
  client: MessagesClient,
  job: Job,
  inventory: KeywordInventory,
  reportError?: (message: string) => void,
  meter?: UsageMeter,
): Promise<Coverage | null> {
  const required = await extractRequirements(client, job, reportError, meter);
  if (required === null) return null;

  const exact = computeCoverage(required, inventory);
  if (exact.missing.length === 0) return exact;

  const credits = await adjudicateUnmatched(client, exact.missing, inventory, reportError, meter);
  return applyAdjudication(exact, credits);
}
