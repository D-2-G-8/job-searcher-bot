import { describe, expect, it, vi } from "vitest";
import { suggestForGaps } from "../../src/pipeline/suggest.ts";
import type { ExperienceBullet } from "../../src/profile/types.ts";

const bullets: ExperienceBullet[] = [
  {
    company: "Lada",
    ru: "Вывела распределённую систему массовой загрузки в production, устранив race conditions (Node.js, Kafka, PostgreSQL).",
    en: "Delivered a distributed ingestion pipeline to production by re-architecting it to workflow orchestration (Node.js, Kafka, PostgreSQL).",
  },
  {
    company: "Leroy Merlin",
    ru: "Запустила как tech lead 0-to-1 продукт с end-to-end ownership.",
    en: "Spearheaded a 0-to-1 user-facing product to production as tech lead, owning architecture through launch.",
  },
];

const gaps = [
  { keyword: "API design", postings: 12 },
  { keyword: "Rust", postings: 4 },
];

function client(output: unknown, stopReason = "end_turn") {
  const parse = vi.fn(async (_params: unknown) => ({
    parsed_output: output,
    stop_reason: stopReason,
  }));
  return { client: { messages: { parse } }, parse };
}

describe("suggestForGaps", () => {
  it("returns a covered suggestion with its wording and the bullet it cites", async () => {
    const { client: c } = client({
      suggestions: [
        {
          keyword: "API design",
          verdict: "covered",
          wording: "Designed the ingestion pipeline's service APIs and their contracts.",
          fromBullet: "Delivered a distributed ingestion pipeline to production",
        },
      ],
    });
    const [s] = await suggestForGaps(c as any, [gaps[0]!], bullets, "en");
    expect(s?.verdict).toBe("covered");
    expect(s?.wording).toContain("APIs");
    expect(s?.fromBullet).toContain("distributed ingestion pipeline");
  });

  it("downgrades a covered verdict whose cited bullet does not exist (D-13)", async () => {
    const { client: c } = client({
      suggestions: [
        {
          keyword: "API design",
          verdict: "covered",
          wording: "Led the company's API platform.",
          fromBullet: "Ran a team of forty engineers",
        },
      ],
    });
    const [s] = await suggestForGaps(c as any, [gaps[0]!], bullets, "en");
    expect(s?.verdict).toBe("unclear");
    expect(s?.wording).toBeNull();
  });

  it("downgrades a covered verdict that cites nothing", async () => {
    const { client: c } = client({
      suggestions: [
        { keyword: "API design", verdict: "covered", wording: "Designed APIs.", fromBullet: null },
      ],
    });
    expect((await suggestForGaps(c as any, [gaps[0]!], bullets, "en"))[0]?.verdict).toBe("unclear");
  });

  it("keeps an absent verdict and offers no wording (D-14)", async () => {
    const { client: c } = client({
      suggestions: [
        { keyword: "Rust", verdict: "absent", wording: null, fromBullet: null },
      ],
    });
    const [s] = await suggestForGaps(c as any, [gaps[1]!], bullets, "en");
    expect(s?.verdict).toBe("absent");
    expect(s?.wording).toBeNull();
  });

  it("strips wording from an absent verdict even if the model supplied some", async () => {
    const { client: c } = client({
      suggestions: [
        { keyword: "Rust", verdict: "absent", wording: "Wrote Rust in production.", fromBullet: null },
      ],
    });
    expect((await suggestForGaps(c as any, [gaps[1]!], bullets, "en"))[0]?.wording).toBeNull();
  });

  it("drops a suggestion for a keyword that was not in the gap list", async () => {
    const { client: c } = client({
      suggestions: [
        { keyword: "Kubernetes", verdict: "covered", wording: "x", fromBullet: "Delivered a distributed ingestion pipeline" },
      ],
    });
    expect(await suggestForGaps(c as any, [gaps[0]!], bullets, "en")).toEqual([]);
  });

  it("sends the Russian bullets when the target language is Russian (D-5)", async () => {
    const { client: c, parse } = client({ suggestions: [] });
    await suggestForGaps(c as any, gaps, bullets, "ru");
    const prompt = String((parse.mock.calls[0]![0] as any).messages[0].content);
    expect(prompt).toContain("Вывела распределённую систему");
    expect(prompt).not.toContain("Delivered a distributed ingestion pipeline");
  });

  it("uses the strong model and sets no forbidden parameters", async () => {
    const { client: c, parse } = client({ suggestions: [] });
    await suggestForGaps(c as any, gaps, bullets, "en");
    const params = parse.mock.calls[0]![0] as any;
    expect(params.model).toBe("claude-opus-5");
    expect(params.temperature).toBeUndefined();
    expect(params.top_p).toBeUndefined();
    expect(params.top_k).toBeUndefined();
    expect(params.thinking).toBeUndefined();
    expect(params.output_config.effort).toBe("high");
  });

  it("makes one batched request for all gaps, not one per gap", async () => {
    const { client: c, parse } = client({ suggestions: [] });
    await suggestForGaps(c as any, gaps, bullets, "en");
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("makes no request and returns nothing when there are no gaps", async () => {
    const { client: c, parse } = client({ suggestions: [] });
    expect(await suggestForGaps(c as any, [], bullets, "en")).toEqual([]);
    expect(parse).not.toHaveBeenCalled();
  });

  it("returns an empty list on refusal rather than inventing suggestions", async () => {
    const { client: c } = client(null, "refusal");
    expect(await suggestForGaps(c as any, gaps, bullets, "en")).toEqual([]);
  });

  it("returns an empty list when the request throws", async () => {
    const parse = vi.fn().mockRejectedValue(new Error("network down"));
    expect(await suggestForGaps({ messages: { parse } } as any, gaps, bullets, "en")).toEqual([]);
  });
});
