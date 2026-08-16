import { describe, expect, it } from "vitest";
import { formatRunReport } from "../../src/store/runReport.ts";
import type { RunLogEntry } from "../../src/pipeline/types.ts";

function entry(over: Partial<RunLogEntry> = {}): RunLogEntry {
  return {
    startedAt: "2026-08-16T13:18:27.786Z",
    finishedAt: "2026-08-16T13:22:00.000Z",
    summary: {} as never,
    usage: { costUsd: 1.91 } as never,
    gaps: [],
    results: [
      {
        jobId: "s:1",
        title: "Staff Full-Stack Software Engineer",
        company: "Scale AI",
        url: "https://example.com/jobs/1",
        location: "London, UK",
        band: "below",
        coverage: {
          required: ["Python", "React", "Kubernetes"],
          matched: [{ required: "React", creditedTo: "React", via: "exact" }],
          missing: ["Python", "Kubernetes"],
          percent: 33,
        },
      },
    ],
    ...over,
  } as RunLogEntry;
}

describe("formatRunReport", () => {
  it("gives the three things the owner asked for: link, role, keyword list", () => {
    const out = formatRunReport(entry());
    expect(out).toContain("https://example.com/jobs/1");
    expect(out).toContain("Staff Full-Stack Software Engineer");
    expect(out).toContain("Python, React, Kubernetes");
  });

  it("never abbreviates the keyword list — it is the tailoring checklist", () => {
    const required = Array.from({ length: 60 }, (_, i) => `kw${i}`);
    const e = entry();
    e.results[0]!.coverage.required = required;
    e.results[0]!.coverage.missing = required;
    const out = formatRunReport(e);
    for (const k of required) expect(out).toContain(k);
    expect(out).not.toContain("…");
  });

  it("stars a model-credited match so it is not mistaken for a literal one", () => {
    const e = entry();
    e.results[0]!.coverage.matched = [
      { required: "UIs", creditedTo: "React", via: "model" },
      { required: "React", creditedTo: "React", via: "exact" },
    ];
    const out = formatRunReport(e);
    expect(out).toContain("UIs*");
    expect(out).toMatch(/(^|[\s,])React(?!\*)/m);
    expect(out).toContain("A real ATS matches strings");
  });

  it("orders postings best-first, so the one worth tailoring for is on top", () => {
    const e = entry();
    e.results = [
      { ...e.results[0]!, title: "Low", coverage: { ...e.results[0]!.coverage, percent: 10 } },
      { ...e.results[0]!, title: "High", coverage: { ...e.results[0]!.coverage, percent: 80 } },
    ];
    const out = formatRunReport(e);
    expect(out.indexOf("High")).toBeLessThan(out.indexOf("Low"));
  });

  it("renders a posting with nothing missing without an empty section", () => {
    const e = entry();
    e.results[0]!.coverage.missing = [];
    expect(formatRunReport(e)).toContain("ADD TO YOUR RESUME (0):");
  });
});

describe("the report says which path produced it", () => {
  it("names the API path and its cost", () => {
    const out = formatRunReport({ ...entry(), via: "api" } as never);
    expect(out).toContain("via the Anthropic API");
    expect(out).toContain("$1.91");
  });

  it("warns that a subscription run's percentages are not comparable", () => {
    const out = formatRunReport({ ...entry(), via: "subscription" } as never);
    expect(out).toContain("subscription");
    expect(out).toContain("no API spend");
    // The whole point: without this the owner compares two runs and concludes
    // the tool is inconsistent.
    expect(out).toMatch(/lower than an API run/i);
  });
});
