import { costOf } from "./pricing.ts";

export interface UsageTotals {
  calls: number;
  /** Calls whose `usage` could not be read — an under-report must announce itself. */
  callsWithoutUsage: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

export interface UsageMeter {
  /**
   * `usage` arrives typed as `unknown` — it is whatever the SDK response
   * handed back, and is parsed defensively. A call is recorded even when the
   * model's output is later rejected: a refused or malformed response was
   * still billed.
   */
  record(model: string, usage: unknown): void;
  totals(): UsageTotals;
}

const TOKEN_FIELDS = [
  "input_tokens",
  "output_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
] as const;

function numberField(usage: Record<string, unknown>, key: string): number {
  const value = usage[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function createUsageMeter(): UsageMeter {
  let calls = 0;
  let callsWithoutUsage = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let costUsd = 0;

  return {
    record(model, usage) {
      calls += 1;

      if (usage === null || usage === undefined || typeof usage !== "object" || Array.isArray(usage)) {
        callsWithoutUsage += 1;
        return;
      }

      const obj = usage as Record<string, unknown>;
      const hasRecognisableField = TOKEN_FIELDS.some((key) => typeof obj[key] === "number");
      if (!hasRecognisableField) {
        callsWithoutUsage += 1;
        return;
      }

      const parsed = {
        inputTokens: numberField(obj, "input_tokens"),
        outputTokens: numberField(obj, "output_tokens"),
        cacheReadTokens: numberField(obj, "cache_read_input_tokens"),
        cacheWriteTokens: numberField(obj, "cache_creation_input_tokens"),
      };

      inputTokens += parsed.inputTokens;
      outputTokens += parsed.outputTokens;
      cacheReadTokens += parsed.cacheReadTokens;
      cacheWriteTokens += parsed.cacheWriteTokens;
      costUsd += costOf(model, parsed);
    },
    totals() {
      return { calls, callsWithoutUsage, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd };
    },
  };
}
