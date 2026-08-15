import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createAshbySource } from "../../src/sources/ashby.ts";

const board = readFileSync(new URL("../fixtures/ashby-board.json", import.meta.url), "utf8");
const parsed = JSON.parse(board) as { jobs: unknown[] };

function stubFetch(body: string, status = 200): typeof fetch {
  return (async () => new Response(body, { status })) as unknown as typeof fetch;
}

describe("createAshbySource", () => {
  it("requests the posting API for the board slug", async () => {
    let seen = "";
    const source = createAshbySource({
      id: "mechanize", company: "Mechanize", board: "mechanize",
      fetchFn: (async (url: string) => { seen = String(url); return new Response(board, { status: 200 }); }) as unknown as typeof fetch,
    });
    await source.fetch();
    expect(seen).toBe("https://api.ashbyhq.com/posting-api/job-board/mechanize");
  });

  it("declares single-escaped content", () => {
    expect(createAshbySource({ id: "m", company: "M", board: "m" }).escapeDepth).toBe(1);
  });

  it("maps every listed posting into a RawJob", async () => {
    const source = createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(board) });
    const jobs = await source.fetch();
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.length).toBeLessThanOrEqual(parsed.jobs.length);
    for (const job of jobs) {
      expect(job.id).not.toBe("");
      expect(job.title).not.toBe("");
      expect(job.url).toMatch(/^https?:\/\//);
      expect(job.updatedAt).not.toBe("");
    }
  });

  it("derives a content-sensitive updatedAt, since Ashby supplies none (D-6)", async () => {
    const one = JSON.parse(board) as any;
    const two = JSON.parse(board) as any;
    two.jobs[0].descriptionHtml = `${two.jobs[0].descriptionHtml}<p>Now also Rust.</p>`;
    const mk = (b: any) => createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(JSON.stringify(b)) });
    const [a] = await mk(one).fetch();
    const [b] = await mk(two).fetch();
    expect(a!.id).toBe(b!.id);
    expect(a!.updatedAt).not.toBe(b!.updatedAt);
  });

  it("gives the same updatedAt for unchanged content", async () => {
    const mk = () => createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(board) });
    const [a] = await mk().fetch();
    const [b] = await mk().fetch();
    expect(a!.updatedAt).toBe(b!.updatedAt);
  });

  it("moves updatedAt on a title-only change, not only on a descriptionHtml change", async () => {
    const one = JSON.parse(board) as any;
    const two = JSON.parse(board) as any;
    two.jobs[0].title = `${two.jobs[0].title} (Updated)`;
    const mk = (b: any) => createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(JSON.stringify(b)) });
    const [a] = await mk(one).fetch();
    const [b] = await mk(two).fetch();
    expect(a!.updatedAt).not.toBe(b!.updatedAt);
  });

  it("moves updatedAt on a location-only change, not only on a descriptionHtml change", async () => {
    const one = JSON.parse(board) as any;
    const two = JSON.parse(board) as any;
    two.jobs[0].location = "A Different City";
    const mk = (b: any) => createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(JSON.stringify(b)) });
    const [a] = await mk(one).fetch();
    const [b] = await mk(two).fetch();
    expect(a!.updatedAt).not.toBe(b!.updatedAt);
  });

  it("drops unlisted postings", async () => {
    const b = JSON.parse(board) as any;
    b.jobs.forEach((j: any) => { j.isListed = false; });
    const source = createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(JSON.stringify(b)) });
    expect(await source.fetch()).toEqual([]);
  });

  it("keeps a posting when isListed is absent, treating missing as listed", async () => {
    const b = JSON.parse(board) as any;
    delete b.jobs[0].isListed;
    const source = createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(JSON.stringify(b)) });
    const jobs = await source.fetch();
    expect(jobs.some((j) => j.id === b.jobs[0].id)).toBe(true);
  });

  it("carries department and team as the department list", async () => {
    const source = createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(board) });
    const [job] = await source.fetch();
    expect(job!.departments.length).toBeGreaterThan(0);
  });

  it("folds the primary location, secondary locations and the remote flag into the location string", async () => {
    const b = JSON.parse(board) as any;
    const primary = b.jobs[0].location;
    delete b.jobs[0].workplaceType;
    b.jobs[0].isRemote = true;
    b.jobs[0].secondaryLocations = [{ location: "Berlin" }];
    const source = createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(JSON.stringify(b)) });
    const [job] = await source.fetch();
    expect(job!.location).toContain(primary);
    expect(job!.location).toContain("Berlin");
    expect(job!.location.toLowerCase()).toContain("remote");
  });

  it("trusts the employer's workplaceType over isRemote — a Hybrid posting is not labeled Remote", async () => {
    const b = JSON.parse(board) as any;
    b.jobs[0].isRemote = true;
    b.jobs[0].workplaceType = "Hybrid";
    const source = createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(JSON.stringify(b)) });
    const [job] = await source.fetch();
    expect(job!.location).not.toContain("Remote");
    expect(job!.location).toContain("Hybrid");
  });

  it("appends nothing extra for an OnSite posting even when isRemote is true", async () => {
    const b = JSON.parse(board) as any;
    b.jobs[0].isRemote = true;
    b.jobs[0].workplaceType = "OnSite";
    const source = createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(JSON.stringify(b)) });
    const [job] = await source.fetch();
    expect(job!.location.toLowerCase()).not.toContain("remote");
    expect(job!.location.toLowerCase()).not.toContain("hybrid");
  });

  it("falls back to isRemote only when workplaceType is absent", async () => {
    const b = JSON.parse(board) as any;
    delete b.jobs[0].workplaceType;
    b.jobs[0].isRemote = true;
    const source = createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch(JSON.stringify(b)) });
    const [job] = await source.fetch();
    expect(job!.location.toLowerCase()).toContain("remote");
  });

  it("names the source and status when the board returns a non-2xx", async () => {
    const source = createAshbySource({ id: "mechanize", company: "M", board: "m", fetchFn: stubFetch("nope", 503) });
    await expect(source.fetch()).rejects.toThrow(/mechanize.*503/is);
  });

  it("rejects a payload without a jobs array rather than returning nothing", async () => {
    const source = createAshbySource({ id: "m", company: "M", board: "m", fetchFn: stubFetch('{"apiVersion":"1"}') });
    await expect(source.fetch()).rejects.toThrow(/jobs/i);
  });
});
