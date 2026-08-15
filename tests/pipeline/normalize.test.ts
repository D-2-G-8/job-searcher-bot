import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { htmlToText, normalize } from "../../src/pipeline/normalize.ts";

const source = { id: "anthropic", company: "Anthropic", escapeDepth: 2 as const };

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

describe("htmlToText escaping depth", () => {
  it("strips double-escaped Greenhouse markup at depth 2", () => {
    expect(htmlToText("&lt;p&gt;Build&amp;nbsp;pipelines.&lt;/p&gt;", 2)).toBe("Build pipelines.");
  });

  it("strips single-escaped Ashby markup at depth 1", () => {
    expect(htmlToText("<p>Build&nbsp;pipelines.</p>", 1)).toBe("Build pipelines.");
  });

  it("keeps code-like text that only LOOKS like a tag, at depth 1", () => {
    expect(htmlToText("<p>Use &lt;div&gt; in your HTML.</p>", 1)).toBe("Use <div> in your HTML.");
  });

  it("keeps code-like text that only LOOKS like a tag, at depth 2", () => {
    expect(htmlToText("&lt;p&gt;Use &amp;lt;div&amp;gt; here.&lt;/p&gt;", 2)).toBe("Use <div> here.");
  });

  it("keeps generics intact rather than eating them as tags", () => {
    expect(htmlToText("<p>Experience with vector&lt;int&gt; templates.</p>", 1)).toBe(
      "Experience with vector<int> templates.",
    );
  });

  it("still decodes the entities the table covers", () => {
    expect(htmlToText("<p>A&mdash;B &amp; C</p>", 1)).toBe("A—B & C");
  });

  it("throws rather than silently treating a missing depth as 1", () => {
    expect(() => htmlToText("<p>x</p>", undefined as unknown as 1 | 2)).toThrow(/escapeDepth/i);
  });

  it("throws on any depth other than 1 or 2", () => {
    expect(() => htmlToText("<p>x</p>", 3 as unknown as 1 | 2)).toThrow(/escapeDepth/i);
  });
});
