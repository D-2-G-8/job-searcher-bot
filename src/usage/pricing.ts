export interface ModelRate {
  /** USD per million tokens. */
  input: number;
  output: number;
}

/**
 * Published list prices, USD per million tokens, checked 2026-08-16.
 * These are a local copy of an external fact: if Anthropic changes prices, or
 * the bot is pointed at a different model, this table is the one place to fix.
 * Costs computed from it are ESTIMATES and every report must say so — they do
 * not know about discounts, batch pricing, or the premium >200K-context tier.
 */
export const RATES: Record<string, ModelRate> = {
  "claude-opus-5": { input: 5, output: 25 },
};

/** Standard cache multipliers against the base input rate. */
export const CACHE_WRITE_MULTIPLIER = 1.25;
export const CACHE_READ_MULTIPLIER = 0.1;

export interface UsageTokens {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * Returns the estimated USD cost of one call's token usage against the local
 * price table. An unpriced model id throws by name rather than silently
 * costing at zero — the whole point of `RATES` is that an unpriced model must
 * be noticed, not averaged away into a healthier-looking total.
 */
export function costOf(model: string, usage: UsageTokens): number {
  const rate = RATES[model];
  if (!rate) {
    throw new Error(`No price entry for model "${model}" — add it to RATES in src/usage/pricing.ts`);
  }

  const inputCost = (usage.inputTokens * rate.input) / 1_000_000;
  const outputCost = (usage.outputTokens * rate.output) / 1_000_000;
  const cacheWriteCost = (usage.cacheWriteTokens * rate.input * CACHE_WRITE_MULTIPLIER) / 1_000_000;
  const cacheReadCost = (usage.cacheReadTokens * rate.input * CACHE_READ_MULTIPLIER) / 1_000_000;

  return inputCost + outputCost + cacheWriteCost + cacheReadCost;
}
