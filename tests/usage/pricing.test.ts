import { describe, expect, it } from "vitest";
import { CACHE_READ_MULTIPLIER, CACHE_WRITE_MULTIPLIER, costOf, RATES } from "../../src/usage/pricing.ts";

describe("costOf", () => {
  it("pins the arithmetic for 1M input + 1M output on claude-opus-5", () => {
    expect(
      costOf("claude-opus-5", {
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toBe(30);
  });

  it("charges cache writes and reads at their multiplier of the base input rate", () => {
    const rate = RATES["claude-opus-5"]!;
    const cost = costOf("claude-opus-5", {
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
    });
    const expected =
      (1_000_000 * rate.input * CACHE_WRITE_MULTIPLIER) / 1_000_000 +
      (1_000_000 * rate.input * CACHE_READ_MULTIPLIER) / 1_000_000;
    expect(cost).toBeCloseTo(expected, 10);
    // Pinned literal so a change to the multipliers is caught even if this
    // test's own arithmetic drifted alongside it: 5 * 1.25 + 5 * 0.1 = 6.75.
    expect(cost).toBeCloseTo(6.75, 10);
  });

  it("returns zero for zero usage", () => {
    expect(
      costOf("claude-opus-5", { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }),
    ).toBe(0);
  });

  it("throws, naming the model id, for an unpriced model", () => {
    expect(() =>
      costOf("claude-haiku-9000", {
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toThrow(/claude-haiku-9000/);
  });
});
