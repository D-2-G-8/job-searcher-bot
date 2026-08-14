import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createGreenhouseSource } from "../../src/sources/greenhouse.ts";

const board = readFileSync(
  new URL("../fixtures/greenhouse-board.json", import.meta.url),
  "utf8",
);
const parsed = JSON.parse(board) as { jobs: unknown[] };

function stubFetch(body: string, status = 200): typeof fetch {
  return (async () =>
    new Response(body, { status, headers: { "content-type": "application/json" } })) as
    unknown as typeof fetch;
}

describe("createGreenhouseSource", () => {
  it("requests the board endpoint with content included", async () => {
    let seen = "";
    const source = createGreenhouseSource({
      id: "anthropic",
      company: "Anthropic",
      board: "anthropic",
      fetchFn: (async (url: string) => {
        seen = String(url);
        return new Response(board, { status: 200 });
      }) as unknown as typeof fetch,
    });
    await source.fetch();
    expect(seen).toBe(
      "https://boards-api.greenhouse.io/v1/boards/anthropic/jobs?content=true",
    );
  });

  it("maps every posting into a RawJob with a non-empty id, title and url", async () => {
    const source = createGreenhouseSource({
      id: "anthropic",
      company: "Anthropic",
      board: "anthropic",
      fetchFn: stubFetch(board),
    });
    const jobs = await source.fetch();
    expect(jobs).toHaveLength(parsed.jobs.length);
    for (const job of jobs) {
      expect(job.id).not.toBe("");
      expect(job.title).not.toBe("");
      expect(job.url).toMatch(/^https?:\/\//);
      expect(typeof job.location).toBe("string");
      expect(Array.isArray(job.departments)).toBe(true);
    }
  });

  it("names the source in the error when the board returns a non-2xx status", async () => {
    const source = createGreenhouseSource({
      id: "anthropic",
      company: "Anthropic",
      board: "anthropic",
      fetchFn: stubFetch("upstream exploded", 503),
    });
    await expect(source.fetch()).rejects.toThrow(/anthropic.*503/is);
  });

  it("rejects a payload without a jobs array instead of returning nothing", async () => {
    const source = createGreenhouseSource({
      id: "anthropic",
      company: "Anthropic",
      board: "anthropic",
      fetchFn: stubFetch('{"unexpected": true}'),
    });
    await expect(source.fetch()).rejects.toThrow(/jobs/i);
  });
});
