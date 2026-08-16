import { describe, expect, it } from "vitest";
import { MAX_TOKENS as EXTRACT_MAX_TOKENS } from "../../src/pipeline/extract.ts";
import { MAX_TOKENS as ADJUDICATE_MAX_TOKENS } from "../../src/pipeline/adjudicate.ts";
import { MAX_TOKENS as SUGGEST_MAX_TOKENS } from "../../src/pipeline/suggest.ts";

// The Anthropic SDK refuses a non-streaming request outright once max_tokens
// implies a timeout over 10 minutes: @anthropic-ai/sdk's
// _calculateNonstreamingTimeout throws when (3600 * maxTokens) / 128000 > 600,
// i.e. above 21,333 tokens. A prior value of 32000 crossed that line at all
// three call sites and made every model call throw before reaching the API
// (observed live: "extract: Streaming is required for operations that may
// take longer than 10 minutes"). This test pins the SDK-derived ceiling
// itself, not a copied literal, so a future edit that raises any site's
// MAX_TOKENS back above the ceiling fails here regardless of what number it
// picks.
const NONSTREAMING_TIMEOUT_SECONDS = 600;
const TOKENS_PER_HOUR_DIVISOR = 128000;
const NONSTREAMING_MAX_TOKENS_CEILING = Math.floor(
  (NONSTREAMING_TIMEOUT_SECONDS * TOKENS_PER_HOUR_DIVISOR) / 3600,
);

describe("non-streaming max_tokens ceiling", () => {
  it("pins the SDK-derived ceiling itself at 21,333 tokens", () => {
    expect(NONSTREAMING_MAX_TOKENS_CEILING).toBe(21_333);
  });

  it.each([
    ["extract.ts", EXTRACT_MAX_TOKENS],
    ["adjudicate.ts", ADJUDICATE_MAX_TOKENS],
    ["suggest.ts", SUGGEST_MAX_TOKENS],
  ])("%s's MAX_TOKENS stays under the non-streaming ceiling", (_name, maxTokens) => {
    expect(maxTokens).toBeLessThanOrEqual(NONSTREAMING_MAX_TOKENS_CEILING);
  });
});
