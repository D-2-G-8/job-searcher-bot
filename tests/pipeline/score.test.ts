import { describe, expect, it, vi } from "vitest";
import { scoreOne } from "../../src/pipeline/score.ts";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";
import type { Job } from "../../src/pipeline/types.ts";

// Every test in this file injected `scoreFn` at the run.ts level, so `scoreOne`
// itself — the function that actually implements D-1b's exact-then-adjudicate
// wiring — was never exercised. These tests mock only the MessagesClient and
// run scoreOne end to end.

const inventory = loadKeywords(`
clusters:
  - name: core
    keywords: [Kafka, PostgreSQL, React]
aliases: {}
`);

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

/** A client whose `parse` returns each entry of `responses` in call order. */
function sequencedClient(responses: unknown[]) {
  let i = 0;
  const parse = vi.fn(async (_params: unknown) => {
    const parsed_output = responses[i];
    i += 1;
    return { parsed_output, stop_reason: "end_turn" };
  });
  return { messages: { parse } };
}

describe("scoreOne", () => {
  it("returns null, not an empty coverage, when extraction fails", async () => {
    const parse = vi.fn().mockRejectedValue(new Error("network down"));
    const client = { messages: { parse } };

    const result = await scoreOne(client as any, job("We need Kafka."), inventory);

    expect(result).toBeNull();
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("calls parse exactly once when exact matching already covers everything", async () => {
    const client = sequencedClient([{ keywords: ["Kafka", "PostgreSQL"] }]);

    const result = await scoreOne(
      client as any,
      job("We need Kafka and PostgreSQL experience."),
      inventory,
    );

    expect(client.messages.parse).toHaveBeenCalledTimes(1);
    expect(result?.missing).toEqual([]);
    expect(result?.matched.every((m) => m.via === "exact")).toBe(true);
  });

  it("calls parse twice when terms are missing, and the adjudication call receives exactly the unmatched terms", async () => {
    const client = sequencedClient([
      { keywords: ["Kafka", "PostgreSQL", "Rust"] },
      { credits: [] },
    ]);

    await scoreOne(
      client as any,
      job("We need Kafka, PostgreSQL and Rust experience."),
      inventory,
    );

    expect(client.messages.parse).toHaveBeenCalledTimes(2);
    const adjudicateParams = client.messages.parse.mock.calls[1]![0] as any;
    const content = adjudicateParams.messages[0].content as string;
    expect(content).toContain("UNMATCHED:\nRust");
    // Kafka and PostgreSQL matched exactly — they must not be re-asked about.
    expect(content).not.toContain("UNMATCHED:\nKafka");
  });

  it("tags the returned coverage via: 'model' only for adjudicated terms and via: 'exact' for the rest", async () => {
    const client = sequencedClient([
      { keywords: ["Kafka", "PostgreSQL", "Rust"] },
      { credits: [{ required: "Rust", creditedTo: "React" }] },
    ]);

    const result = await scoreOne(
      client as any,
      job("We need Kafka, PostgreSQL and Rust experience."),
      inventory,
    );

    expect(result?.missing).toEqual([]);
    const byTerm = new Map(result?.matched.map((m) => [m.required, m]));
    expect(byTerm.get("Kafka")).toEqual({ required: "Kafka", creditedTo: "Kafka", via: "exact" });
    expect(byTerm.get("PostgreSQL")).toEqual({
      required: "PostgreSQL",
      creditedTo: "PostgreSQL",
      via: "exact",
    });
    expect(byTerm.get("Rust")).toEqual({ required: "Rust", creditedTo: "React", via: "model" });
  });
});
