import { describe, expect, it, vi } from "vitest";
import { adjudicateUnmatched } from "../../src/pipeline/adjudicate.ts";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";

const inventory = loadKeywords(`
clusters:
  - name: core
    keywords: [LLM, end-to-end ownership, architecture, Kafka]
aliases: {}
`);

function client(output: unknown, stopReason = "end_turn") {
  const parse = vi.fn(async (_params: unknown) => ({
    parsed_output: output,
    stop_reason: stopReason,
  }));
  return { client: { messages: { parse } }, parse };
}

describe("adjudicateUnmatched", () => {
  it("credits a term the model maps to a real inventory keyword", async () => {
    const { client: c } = client({
      credits: [{ required: "LLM-native", creditedTo: "LLM" }],
    });
    const map = await adjudicateUnmatched(c as any, ["LLM-native"], inventory);
    expect(map.get("LLM-native")).toBe("LLM");
  });

  it("discards a credit naming a keyword the inventory does not hold", async () => {
    const { client: c } = client({
      credits: [{ required: "Rust systems work", creditedTo: "Rust" }],
    });
    const map = await adjudicateUnmatched(c as any, ["Rust systems work"], inventory);
    expect(map.size).toBe(0);
  });

  it("discards a credit for a term that was not in the unmatched list", async () => {
    const { client: c } = client({
      credits: [{ required: "something nobody asked about", creditedTo: "Kafka" }],
    });
    const map = await adjudicateUnmatched(c as any, ["LLM-native"], inventory);
    expect(map.size).toBe(0);
  });

  it("sends one request for the whole batch, not one per term", async () => {
    const { client: c, parse } = client({ credits: [] });
    await adjudicateUnmatched(c as any, ["a", "b", "c", "d"], inventory);
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("makes no request at all when nothing is unmatched", async () => {
    const { client: c, parse } = client({ credits: [] });
    const map = await adjudicateUnmatched(c as any, [], inventory);
    expect(parse).not.toHaveBeenCalled();
    expect(map.size).toBe(0);
  });

  it("uses the strong model and sets no forbidden parameters", async () => {
    const { client: c, parse } = client({ credits: [] });
    await adjudicateUnmatched(c as any, ["x"], inventory);
    const params = parse.mock.calls[0]![0] as any;
    expect(params.model).toBe("claude-opus-5");
    expect(params.temperature).toBeUndefined();
    expect(params.top_p).toBeUndefined();
    expect(params.top_k).toBeUndefined();
    expect(params.thinking).toBeUndefined();
    expect(params.output_config.effort).toBe("high");
  });

  it("returns an empty map on refusal rather than crediting nothing silently", async () => {
    const { client: c } = client(null, "refusal");
    expect((await adjudicateUnmatched(c as any, ["x"], inventory)).size).toBe(0);
  });

  it("returns an empty map when the request throws", async () => {
    const parse = vi.fn().mockRejectedValue(new Error("network down"));
    const map = await adjudicateUnmatched({ messages: { parse } } as any, ["x"], inventory);
    expect(map.size).toBe(0);
  });
});
