import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appendRunLog, runLogPath } from "../../src/store/runLog.ts";
import type { Coverage, RunLogEntry } from "../../src/pipeline/types.ts";
import type { UsageTotals } from "../../src/usage/meter.ts";

function usage(): UsageTotals {
  return {
    calls: 1,
    callsWithoutUsage: 0,
    inputTokens: 1000,
    outputTokens: 100,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.0075,
  };
}

function coverage(over: Partial<Coverage> = {}): Coverage {
  return {
    required: ["Kafka"],
    matched: [{ required: "Kafka", creditedTo: "Kafka", via: "exact" }],
    missing: [],
    percent: 100,
    ...over,
  };
}

function result(
  over: Partial<Omit<RunLogEntry["results"][number], "coverage">> & { required?: string[] } = {},
): RunLogEntry["results"][number] {
  const { required, ...rest } = over;
  return {
    jobId: "s:1",
    title: "Staff Software Engineer",
    company: "Anthropic",
    url: "https://example.com/1",
    location: "San Francisco, CA",
    band: "apply",
    coverage: required !== undefined ? coverage({ required }) : coverage(),
    ...rest,
  };
}

function entry(over: Partial<RunLogEntry> = {}): RunLogEntry {
  return {
    startedAt: "2026-08-16T10:00:00Z",
    finishedAt: "2026-08-16T10:05:00Z",
    summary: {
      fetched: 1,
      filtered: 1,
      droppedForRole: 0,
      droppedRoleTitles: [],
      alreadySent: 0,
      screened: 1,
      alreadyScored: 0,
      droppedForBudget: 0,
      judged: 1,
      unscored: 0,
      below: 0,
      sourceErrors: [],
      modelErrors: [],
      usage: usage(),
    },
    usage: usage(),
    results: [result()],
    gaps: [],
    ...over,
  };
}

describe("appendRunLog", () => {
  it("writes one JSON object per line, appending across runs", () => {
    const dir = mkdtempSync(join(tmpdir(), "runlog-"));
    appendRunLog(dir, entry({ startedAt: "2026-08-16T10:00:00Z" }));
    const path = appendRunLog(dir, entry({ startedAt: "2026-08-16T11:00:00Z" }));
    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1]!).startedAt).toBe("2026-08-16T11:00:00Z");
  });

  it("creates the directory when it does not exist", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "runlog-")), "nested", "logs");
    expect(() => appendRunLog(dir, entry({}))).not.toThrow();
  });

  it("keeps every required keyword, never abbreviating the evidence", () => {
    const dir = mkdtempSync(join(tmpdir(), "runlog-"));
    const required = Array.from({ length: 80 }, (_, i) => `kw-${i}`);
    const path = appendRunLog(dir, entry({ results: [result({ required })] }));
    const parsed = JSON.parse(readFileSync(path, "utf8").trim());
    expect(parsed.results[0].coverage.required).toHaveLength(80);
  });

  it("writes a line that survives a round trip through JSON.parse", () => {
    // Titles and posting text carry quotes, newlines and emoji; a naive
    // template-string writer corrupts the file for every later line too.
    const dir = mkdtempSync(join(tmpdir(), "runlog-"));
    const path = appendRunLog(dir, entry({ results: [result({ title: 'He said "no"\nthen left 🙂' })] }));
    expect(JSON.parse(readFileSync(path, "utf8").trim()).results[0].title).toBe(
      'He said "no"\nthen left 🙂',
    );
  });

  it("puts a run in the file named for its own startedAt date, not the day it happens to run", () => {
    const dir = mkdtempSync(join(tmpdir(), "runlog-"));
    const path = appendRunLog(dir, entry({ startedAt: "2026-01-02T03:04:05Z" }));
    expect(path.endsWith("runs-2026-01-02.jsonl")).toBe(true);
    expect(path).toBe(runLogPath(dir, "2026-01-02T03:04:05Z"));
  });
});
