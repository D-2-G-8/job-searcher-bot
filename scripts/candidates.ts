/**
 * Task 24, step 1 of the subscription path: everything a `/search` run does
 * up to the model call. Fetches, filters and screens postings using the same
 * `src/` pipeline the Telegram bot uses — this script never re-derives any
 * of that logic — then emits the postings still worth extracting keywords
 * from, as JSON, for `.claude/commands/scan.md` to hand to Claude Code
 * agents (`.claude/agents/posting-extractor.md`) in place of a paid API call.
 *
 * Usage:
 *   node --experimental-strip-types scripts/candidates.ts [--limit N] [--all] [--floor N]
 *
 *   --limit N   Score at most N postings this run, overriding profile.maxJudge.
 *               `--limit all` removes the cap entirely: every screened
 *               posting is emitted. Meant for the subscription path, where a
 *               wide run costs no money — but note it is still bounded by
 *               time and by subscription tokens, so prefer several capped
 *               runs: the scored record makes each one pick up where the
 *               last stopped.
 *   --floor N   Override profile.screenFloor for this run only. The floor in
 *               profile.yaml is set to control API SPEND on the paid /search
 *               path; the subscription path spends no money, so it can afford
 *               to look wider. A real posting was missed at floor 5 with four
 *               hits — one short — so this exists to widen without making the
 *               paid path more expensive.
 *   --all       Ignore the "already scored against this inventory" record —
 *               mirrors `/search all`. Does NOT touch the "already sent"
 *               history; this script only ever reads it indirectly via the
 *               scored table, and never marks anything sent.
 *
 * Output contract: the JSON described below is written to stdout UNLESS it
 * would exceed 1MB, in which case it is written to a temp file instead and
 * the file's absolute path is printed to stdout as the only line — callers
 * must check size/shape before parsing stdout as JSON. A one-line funnel
 * summary is always written to stderr, so both the JSON/path and a
 * human-readable count are available from a single invocation.
 *
 *   {
 *     "startedAt": "<ISO 8601, captured before fetching>",
 *     "fingerprint": "<inventoryFingerprint(inventory)>",
 *     "summaryCounts": {
 *       "fetched": number,
 *       "kept": number,          // survived hardFilter
 *       "screened": number,      // survived screen()
 *       "droppedForRole": number,
 *       "droppedRoleTitles": string[],  // up to 10, mirrors RunSummary
 *       "alreadyScored": number, // screened but already scored against fingerprint (skipped unless --all)
 *       "droppedForBudget": number, // eligible but past the cap
 *       "sourceErrors": string[]
 *     },
 *     "candidates": [
 *       {
 *         "jobId": "...", "title": "...", "company": "...", "url": "...",
 *         "location": "...", "text": "...",
 *         // Structural fields not shown in the task brief's example but
 *         // required so scripts/finish-run.ts can reconstruct a full Job
 *         // (for computeCoverage/markScored/the run log) without re-fetching:
 *         "updatedAt": "...", "sourceId": "...", "locationTags": [...],
 *         "language": "en" | "ru", "departments": [...]
 *       }
 *     ]
 *   }
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hardFilter } from "../src/pipeline/hardFilter.ts";
import { normalize } from "../src/pipeline/normalize.ts";
import { screen } from "../src/pipeline/screen.ts";
import { inventoryFingerprint, loadKeywords } from "../src/keywords/loadKeywords.ts";
import { loadProfile } from "../src/profile/loadProfile.ts";
import { loadSources } from "../src/sources/registry.ts";
import { openSeenStore } from "../src/store/seen.ts";
import type { Job, LocationTag } from "../src/pipeline/types.ts";
import type { Lang } from "../src/profile/types.ts";
import type { SeenStore } from "../src/store/seen.ts";
import type { JobSource } from "../src/sources/types.ts";
import type { Profile } from "../src/profile/types.ts";
import type { KeywordInventory } from "../src/keywords/types.ts";

const MAX_STDOUT_BYTES = 1_000_000;

export interface CandidateRecord {
  jobId: string;
  title: string;
  company: string;
  url: string;
  location: string;
  text: string;
  updatedAt: string;
  sourceId: string;
  locationTags: LocationTag[];
  language: Lang;
  departments: string[];
}

export interface CandidatesFile {
  startedAt: string;
  fingerprint: string;
  summaryCounts: {
    fetched: number;
    kept: number;
    screened: number;
    droppedForRole: number;
    droppedRoleTitles: string[];
    alreadyScored: number;
    droppedForBudget: number;
    sourceErrors: string[];
  };
  candidates: CandidateRecord[];
}

export function toCandidateRecord(job: Job): CandidateRecord {
  return {
    jobId: job.id,
    title: job.title,
    company: job.company,
    url: job.url,
    location: job.location,
    text: job.text,
    updatedAt: job.updatedAt,
    sourceId: job.sourceId,
    locationTags: job.locationTags,
    language: job.language,
    departments: job.departments,
  };
}

export interface CandidatesDeps {
  sources: JobSource[];
  profile: Profile;
  inventory: KeywordInventory;
  store: SeenStore;
}

export interface CandidatesOptions {
  limit?: number;
  floor?: number;
  all: boolean;
}

/**
 * The pure funnel: fetch -> normalize -> hardFilter -> screen -> drop
 * already-scored -> cap. Every stage calls the identical `src/` function the
 * Telegram bot's `runSearch` calls (see src/run.ts) — this is the "no
 * duplicated logic" rule from the task brief, applied to the fetch/filter
 * side the way locatable.ts applies it to the guard.
 *
 * Deliberately does NOT touch `filterNew`/`markSent` (the "already sent to
 * Telegram" history): this script's output is a report to read, not a
 * delivery, so what matters is not re-paying to re-derive an answer already
 * known (the scored table), not what has already been pushed as a card.
 */
export async function buildCandidates(
  deps: CandidatesDeps,
  opts: CandidatesOptions,
): Promise<CandidatesFile> {
  const startedAt = new Date().toISOString();
  const sourceErrors: string[] = [];

  const all: Job[] = [];
  for (const source of deps.sources) {
    try {
      const raws = await source.fetch();
      all.push(...raws.map((r) => normalize(r, source)));
    } catch (error) {
      sourceErrors.push(`${source.id}: ${(error as Error).message}`);
    }
  }

  const { kept, dropped } = hardFilter(all, deps.profile);
  const roleDrops = dropped.filter((d) => d.reason.startsWith("role: "));
  const droppedForRole = roleDrops.length;
  const droppedRoleTitles = roleDrops.slice(0, 10).map((d) => d.job.title);

  const screened = screen(kept, deps.inventory, opts.floor ?? deps.profile.screenFloor);

  const fingerprint = inventoryFingerprint(deps.inventory);
  const notYetScored = opts.all
    ? screened.map((s) => s.job)
    : deps.store.filterUnscored(
        screened.map((s) => s.job),
        fingerprint,
      );
  const notYetScoredIds = new Set(notYetScored.map((j) => j.id));
  const eligible = screened.filter((s) => notYetScoredIds.has(s.job.id));
  const alreadyScored = screened.length - eligible.length;

  const cap = opts.limit ?? deps.profile.maxJudge;
  const capped = eligible.slice(0, cap);
  const droppedForBudget = eligible.length - capped.length;

  return {
    startedAt,
    fingerprint,
    summaryCounts: {
      fetched: all.length,
      kept: kept.length,
      screened: screened.length,
      droppedForRole,
      droppedRoleTitles,
      alreadyScored,
      droppedForBudget,
      sourceErrors,
    },
    candidates: capped.map((c) => toCandidateRecord(c.job)),
  };
}

function parseArgs(argv: string[]): CandidatesOptions {
  let limit: number | undefined;
  let floor: number | undefined;
  let all = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--limit") {
      const value = argv[i + 1];
      if (value === "all") {
        limit = Number.POSITIVE_INFINITY;
        i += 1;
        continue;
      }
      const n = Number(value);
      if (value === undefined || !Number.isInteger(n) || n <= 0) {
        throw new Error(`--limit requires a positive integer, got ${JSON.stringify(value)}`);
      }
      limit = n;
      i += 1;
    } else if (arg === "--floor") {
      const value = argv[i + 1];
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0) {
        throw new Error(`--floor requires a non-negative integer, got ${JSON.stringify(value)}`);
      }
      floor = n;
      i += 1;
    } else if (arg === "--all") {
      all = true;
    } else {
      throw new Error(`Unrecognised argument: ${arg}. Usage: candidates.ts [--limit N] [--floor N] [--all]`);
    }
  }
  return { limit, floor, all };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const here = (p: string) => new URL(p, import.meta.url);

  // Same config, same files, same relative depth as src/index.ts — scripts/
  // sits alongside src/ at the repo root.
  const profile = loadProfile(
    readFileSync(here("../../about-me.md"), "utf8"),
    readFileSync(here("../config/profile.yaml"), "utf8"),
  );
  const inventory = loadKeywords(readFileSync(here("../config/keywords.yaml"), "utf8"));
  const sources = loadSources(readFileSync(here("../config/sources.yaml"), "utf8"));
  const store = openSeenStore(here("../seen.sqlite").pathname);

  try {
    const result = await buildCandidates({ sources, profile, inventory, store }, opts);
    const json = JSON.stringify(result, null, 2);
    const bytes = Buffer.byteLength(json, "utf8");

    const { summaryCounts, candidates } = result;
    console.error(
      `candidates: fetched ${summaryCounts.fetched} · kept ${summaryCounts.kept} · ` +
        `screened ${summaryCounts.screened} · droppedForRole ${summaryCounts.droppedForRole} · ` +
        `alreadyScored ${summaryCounts.alreadyScored} · droppedForBudget ${summaryCounts.droppedForBudget} · ` +
        `candidates ${candidates.length}`,
    );
    if (summaryCounts.sourceErrors.length > 0) {
      console.error(`candidates: source errors — ${summaryCounts.sourceErrors.join("; ")}`);
    }

    if (bytes > MAX_STDOUT_BYTES) {
      const dir = mkdtempSync(join(tmpdir(), "job-searcher-candidates-"));
      const path = join(dir, "candidates.json");
      writeFileSync(path, json, "utf8");
      console.error(`candidates: ${bytes} bytes exceeds the 1MB stdout cap — wrote the file instead.`);
      console.log(path);
    } else {
      console.log(json);
    }
  } finally {
    store.close();
  }
}

// Only run the CLI when this file is the entry point — lets
// tests/scripts/*.test.ts import buildCandidates/toCandidateRecord without
// triggering a real fetch, a real seen.sqlite open, or real config reads.
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error(`candidates: ${(error as Error).message}`);
    process.exitCode = 1;
  });
}
