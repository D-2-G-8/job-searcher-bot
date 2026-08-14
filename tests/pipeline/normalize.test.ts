import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalize } from "../../src/pipeline/normalize.ts";

const source = { id: "anthropic", company: "Anthropic" };

const raw = {
  id: "5101378008",
  title: "Staff Software Engineer, People Products",
  location: "Remote-Friendly (Travel Required) | San Francisco, CA",
  url: "https://job-boards.greenhouse.io/anthropic/jobs/5101378008",
  contentHtml:
    "&lt;p&gt;Build full-stack&amp;nbsp;end-to-end.&lt;/p&gt;\n&lt;p&gt;Ship LLM-native workflows.&lt;/p&gt;",
  departments: ["Engineering & Design - Product"],
  updatedAt: "2026-08-01T10:00:00-04:00",
};

describe("normalize", () => {
  it("decodes escaped HTML and strips tags down to readable text", () => {
    expect(normalize(raw, source).text).toBe(
      "Build full-stack end-to-end. Ship LLM-native workflows.",
    );
  });

  it("carries identity and provenance through unchanged", () => {
    const job = normalize(raw, source);
    expect(job.id).toBe("anthropic:5101378008");
    expect(job.sourceId).toBe("anthropic");
    expect(job.company).toBe("Anthropic");
    expect(job.title).toBe("Staff Software Engineer, People Products");
    expect(job.url).toBe(raw.url);
    expect(job.updatedAt).toBe(raw.updatedAt);
  });

  it("tags the location and detects the language", () => {
    const job = normalize(raw, source);
    expect(job.locationTags.sort()).toEqual(["remote", "usa"]);
    expect(job.language).toBe("en");
  });

  it("produces empty text rather than throwing on a posting with no content", () => {
    expect(normalize({ ...raw, contentHtml: "" }, source).text).toBe("");
  });

  it("fully decodes all named and numeric entities in real fixture data", () => {
    const fixtureData = readFileSync(
      new URL("../fixtures/greenhouse-board.json", import.meta.url),
      "utf8",
    );
    const { jobs } = JSON.parse(fixtureData) as {
      jobs: Array<{ id: string; title: string; location: { name: string }; absolute_url: string; content: string; departments: Array<{ name: string }>; updated_at: string }>;
    };

    for (const rawJob of jobs) {
      const job = normalize(
        {
          id: String(rawJob.id),
          title: rawJob.title,
          location: rawJob.location.name,
          url: rawJob.absolute_url,
          contentHtml: rawJob.content,
          departments: rawJob.departments.map((d) => d.name),
          updatedAt: rawJob.updated_at,
        },
        source,
      );

      // Assert no HTML entities (named or numeric) survive in the text
      const undecodedEntity = /&(?:[a-z]+|#(?:\d+|x[0-9a-f]+));/i.exec(job.text);
      expect(undecodedEntity).toBeNull();
    }
  });
});
