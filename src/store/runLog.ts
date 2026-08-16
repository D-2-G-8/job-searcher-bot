import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { RunLogEntry } from "../pipeline/types.ts";
import { formatRunReport } from "./runReport.ts";

/**
 * The file a given run's entry lands (or landed) in, derived from the run's
 * own `startedAt` rather than a clock read here — so the same run always maps
 * to the same file, and `/last` can point back at exactly the file its own
 * `appendRunLog` call wrote to.
 */
export function runLogPath(dir: string, startedAt: string): string {
  // startedAt is an ISO-8601 timestamp; its first 10 characters are always
  // YYYY-MM-DD regardless of time-of-day or timezone offset formatting.
  const date = startedAt.slice(0, 10);
  return join(dir, `runs-${date}.jsonl`);
}

/**
 * Task 23: the primary deliverable. One JSON object per line, appended —
 * never rewritten — so a run that already landed on disk survives every bug
 * in the rest of this program. Readable with `cat`/`grep`/`jq` without the
 * bot running.
 *
 * Returns the path written, so callers (namely `/last`) can point the owner
 * at the exact file without re-deriving the date themselves.
 */
export function appendRunLog(dir: string, entry: RunLogEntry): string {
  mkdirSync(dir, { recursive: true });
  const path = runLogPath(dir, entry.startedAt);
  // JSON.stringify, never a template string: titles and posting text carry
  // quotes, newlines and emoji that a hand-built line would corrupt — and
  // would corrupt every later line in the file too, since JSONL depends on
  // exactly one JSON value per line.
  appendFileSync(path, JSON.stringify(entry) + "\n", "utf8");
  return path;
}

/**
 * The report file for a run's day. Sibling of the JSONL, same naming, `.txt`.
 */
export function runReportPath(dir: string, startedAt: string): string {
  return join(dir, `runs-${startedAt.slice(0, 10)}.txt`);
}

/**
 * The readable half of the same record: link, role and keyword list per
 * posting, which is the form the owner actually works from when tailoring a
 * resume to one posting. Appended alongside the JSONL rather than derived from
 * it at read time, so the two cannot drift.
 */
export function appendRunReport(dir: string, entry: RunLogEntry): string {
  mkdirSync(dir, { recursive: true });
  const path = runReportPath(dir, entry.startedAt);
  appendFileSync(path, formatRunReport(entry) + "\n\n", "utf8");
  return path;
}
