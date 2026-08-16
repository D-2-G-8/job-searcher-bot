import { describe, expect, it } from "vitest";
import { createUsageMeter } from "../../src/usage/meter.ts";
import { costOf } from "../../src/usage/pricing.ts";

describe("createUsageMeter", () => {
  it("accumulates tokens and cost across two calls, summing each call's cost", () => {
    const meter = createUsageMeter();
    meter.record("claude-opus-5", { input_tokens: 1000, output_tokens: 200 });
    meter.record("claude-opus-5", { input_tokens: 500, output_tokens: 100 });

    const totals = meter.totals();
    expect(totals.calls).toBe(2);
    expect(totals.callsWithoutUsage).toBe(0);
    expect(totals.inputTokens).toBe(1500);
    expect(totals.outputTokens).toBe(300);

    const expectedCost =
      costOf("claude-opus-5", { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 }) +
      costOf("claude-opus-5", { inputTokens: 500, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 });
    expect(totals.costUsd).toBeCloseTo(expectedCost, 10);
  });

  it("counts cache tokens too", () => {
    const meter = createUsageMeter();
    meter.record("claude-opus-5", {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 2000,
    });
    const totals = meter.totals();
    expect(totals.cacheReadTokens).toBe(1000);
    expect(totals.cacheWriteTokens).toBe(2000);
    expect(totals.costUsd).toBeGreaterThan(0);
  });

  it("raises callsWithoutUsage and adds no cost when usage is undefined", () => {
    const meter = createUsageMeter();
    meter.record("claude-opus-5", undefined);
    const totals = meter.totals();
    expect(totals.callsWithoutUsage).toBe(1);
    expect(totals.costUsd).toBe(0);
    expect(totals.inputTokens).toBe(0);
    expect(totals.outputTokens).toBe(0);
  });

  it("raises callsWithoutUsage and adds no cost when usage is null", () => {
    const meter = createUsageMeter();
    meter.record("claude-opus-5", null);
    expect(meter.totals().callsWithoutUsage).toBe(1);
  });

  it("counts a call with only input_tokens, treating output as 0 — not as unreadable", () => {
    const meter = createUsageMeter();
    meter.record("claude-opus-5", { input_tokens: 100 });
    const totals = meter.totals();
    expect(totals.callsWithoutUsage).toBe(0);
    expect(totals.inputTokens).toBe(100);
    expect(totals.outputTokens).toBe(0);
    expect(totals.costUsd).toBeCloseTo(
      costOf("claude-opus-5", { inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }),
      10,
    );
  });

  it("counts a garbage-shaped usage value as callsWithoutUsage", () => {
    const meter = createUsageMeter();
    meter.record("claude-opus-5", "nope");
    const totals = meter.totals();
    expect(totals.callsWithoutUsage).toBe(1);
    expect(totals.costUsd).toBe(0);
  });

  it("counts an object with no recognisable token field as callsWithoutUsage", () => {
    const meter = createUsageMeter();
    meter.record("claude-opus-5", { totally: "unrelated" });
    expect(meter.totals().callsWithoutUsage).toBe(1);
  });

  it("counts calls (including unreadable ones) in the total call count", () => {
    const meter = createUsageMeter();
    meter.record("claude-opus-5", { input_tokens: 1, output_tokens: 1 });
    meter.record("claude-opus-5", undefined);
    meter.record("claude-opus-5", "garbage");
    const totals = meter.totals();
    expect(totals.calls).toBe(3);
    expect(totals.callsWithoutUsage).toBe(2);
  });

  it("starts every field at zero before any call is recorded", () => {
    const totals = createUsageMeter().totals();
    expect(totals).toEqual({
      calls: 0,
      callsWithoutUsage: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
    });
  });

  it("propagates costOf's throw for an unpriced model rather than silently costing it at zero", () => {
    const meter = createUsageMeter();
    expect(() => meter.record("nonexistent-model", { input_tokens: 1, output_tokens: 1 })).toThrow(
      /nonexistent-model/,
    );
  });
});
