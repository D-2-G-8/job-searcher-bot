import { describe, expect, it, vi } from "vitest";
import { extractRequirements } from "../../src/pipeline/extract.ts";
import type { Job } from "../../src/pipeline/types.ts";

function job(text: string): Job {
  return {
    id: "s:1",
    sourceId: "s",
    title: "Staff Software Engineer",
    company: "Anthropic",
    location: "San Francisco, CA",
    locationTags: ["usa"],
    url: "https://example.com/1",
    text,
    language: "en",
    departments: [],
    updatedAt: "2026-08-01T00:00:00Z",
  };
}

function client(output: unknown, stopReason = "end_turn") {
  const parse = vi.fn(async (_params: unknown) => ({ parsed_output: output, stop_reason: stopReason }));
  return { client: { messages: { parse } }, parse };
}

describe("extractRequirements", () => {
  it("returns the keywords the model extracted", async () => {
    const { client: c } = client({ keywords: ["Kafka", "PostgreSQL"] });
    const j = job("We need Kafka and PostgreSQL experience.");
    expect(await extractRequirements(c as any, j)).toEqual(["Kafka", "PostgreSQL"]);
  });

  it("drops a keyword that does not appear in the posting text (D-4a)", async () => {
    const { client: c } = client({ keywords: ["Kafka", "Rust"] });
    const j = job("We need Kafka experience.");
    expect(await extractRequirements(c as any, j)).toEqual(["Kafka"]);
  });

  it("drops a short keyword that is only a substring spanning two adjacent words (D-4a boundary)", async () => {
    const { client: c } = client({ keywords: ["Go"] });
    const j = job("We value candidates with strong opinions, loosely held.");
    expect(await extractRequirements(c as any, j)).toEqual([]);
  });

  it("locates a keyword case-insensitively and across different punctuation between the same word boundaries", async () => {
    const { client: c } = client({ keywords: ["front-end"] });
    const j = job("Looking for a strong FRONT END engineer.");
    expect(await extractRequirements(c as any, j)).toEqual(["front-end"]);
  });

  it("uses the strong model and sets no forbidden parameters", async () => {
    const { client: c, parse } = client({ keywords: ["Kafka"] });
    await extractRequirements(c as any, job("Kafka"));
    const params = parse.mock.calls[0]![0] as any;
    expect(params.model).toBe("claude-opus-5");
    expect(params.temperature).toBeUndefined();
    expect(params.top_p).toBeUndefined();
    expect(params.top_k).toBeUndefined();
    expect(params.thinking).toBeUndefined();
    expect(params.output_config.effort).toBe("high");
  });

  it("returns null on a refusal rather than pretending the posting has no requirements", async () => {
    const { client: c } = client(null, "refusal");
    expect(await extractRequirements(c as any, job("Kafka"))).toBeNull();
  });

  it("returns null when the request throws", async () => {
    const parse = vi.fn().mockRejectedValue(new Error("network down"));
    expect(await extractRequirements({ messages: { parse } } as any, job("Kafka"))).toBeNull();
  });
});
