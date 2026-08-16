/**
 * Task 24, step 2 of the subscription path: everything a `/search` run does
 * AFTER the model call — except here the "model call" was a Claude Code
 * subagent (`.claude/agents/posting-extractor.md`), not the paid API.
 *
 * Reuses the exact same `src/` functions the Telegram bot uses for this half
 * of a run: `filterLocatable` (the D-4a guard, Task 24), `computeCoverage`,
 * `rank`, `aggregateGaps`, `appendRunLog`, `appendRunReport`,
 * `store.recordRun` (via the bot's own `toNewRun` mapping), `store.markScored`
 * and `store.saveGaps`. None of that is re-derived here — see the task brief's
 * "no duplicated logic" rule.
 *
 * Usage:
 *   node --experimental-strip-types scripts/finish-run.ts <candidates.json> <extractions.json>
 *
 *   <candidates.json>   The file scripts/candidates.ts wrote (or the file
 *                        path it printed, if the JSON exceeded 1MB).
 *   <extractions.json>  { "startedAt": "...", "extractions": { "<jobId>": ["term", ...] } }
 *                        One entry per candidate a posting-extractor agent
 *                        actually returned. A candidate with no entry is
 *                        counted as unscored (retried next run), never as a
 *                        zero-coverage result — same discipline as scoreOne
 *                        returning null in the API path.
 *
 * Writes all three sinks exactly as the bot does (appendRunLog,
 * appendRunReport, store.recordRun), and calls store.markScored so a
 * subscription run and an API run agree on what still needs scoring —
 * without this a posting scored via /scan would be re-scored (and re-billed,
 * on the API path) forever.
 *
 * costUsd is always 0 here — never fabricated — and the log entry carries
 * `via: "subscription"` so a later reader of logs/*.jsonl can tell why a run
 * cost nothing, rather than assuming the meter under-reported.
 */
import { readFileSync } from "node:fs";
import { computeCoverage } from "../src/pipeline/coverage.ts";
import { aggregateGaps, type Gap } from "../src/pipeline/gaps.ts";
import { filterLocatable } from "../src/pipeline/locatable.ts";
import { rank } from "../src/pipeline/rank.ts";
import { inventoryFingerprint, loadKeywords } from "../src/keywords/loadKeywords.ts";
import { loadProfile } from "../src/profile/loadProfile.ts";
import { openSeenStore } from "../src/store/seen.ts";
import { appendRunLog, appendRunReport } from "../src/store/runLog.ts";
import { toNewRun } from "../src/telegram/bot.ts";
import type { Coverage, Job, RunLogEntry, RunSummary } from "../src/pipeline/types.ts";
import type { UsageTotals } from "../src/usage/meter.ts";
import type { Profile } from "../src/profile/types.ts";
import type { KeywordInventory } from "../src/keywords/types.ts";
import type { SeenStore } from "../src/store/seen.ts";
import type { CandidateRecord, CandidatesFile } from "./candidates.ts";

export interface ExtractionsFile {
  startedAt: string;
  extractions: Record<string, string[]>;
}

export interface FinishDeps {
  inventory: KeywordInventory;
  profile: Profile;
  store: SeenStore;
  logDir: string;
}

export interface FinishResult {
  entry: RunLogEntry;
  logPath: string;
  reportPath: string;
  runId: number;
  unscoredJobIds: string[];
}

function toJob(c: CandidateRecord): Job {
  return {
    id: c.jobId,
    sourceId: c.sourceId,
    title: c.title,
    company: c.company,
    location: c.location,
    locationTags: c.locationTags,
    url: c.url,
    text: c.text,
    language: c.language,
    departments: c.departments,
    updatedAt: c.updatedAt,
  };
}

function zeroUsage(): UsageTotals {
  // Task 24: this run went through Claude Code, not the API — every field
  // here is a real zero (no calls were made), never an estimate.
  return {
    calls: 0,
    callsWithoutUsage: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
  };
}

/**
 * The pure core: given a parsed candidates file and a parsed extractions
 * file, produces the same RunLogEntry shape buildRunLogEntry (telegram/bot.ts)
 * produces, and writes it to all three sinks. Separated from the CLI wrapper
 * below so tests can exercise it with an in-memory store and a tmp log dir,
 * without touching real config or a real database.
 */
export async function runFinish(
  deps: FinishDeps,
  candidatesFile: CandidatesFile,
  extractionsFile: ExtractionsFile,
): Promise<FinishResult> {
  const finishedAt = new Date().toISOString();

  // Coverage below is computed against the CURRENTLY loaded inventory (as
  // computeCoverage always is), so markScored must record against that same
  // fingerprint — recomputed fresh here, not trusted from candidatesFile —
  // so the two never disagree about what a posting was actually scored
  // against, even if config/keywords.yaml changed between `candidates.ts`
  // and this script running.
  const fingerprint = inventoryFingerprint(deps.inventory);
  if (fingerprint !== candidatesFile.fingerprint) {
    console.error(
      `finish-run: WARNING — the keyword inventory changed since candidates.ts ran ` +
        `(${candidatesFile.fingerprint} -> ${fingerprint}). Coverage below is computed against ` +
        `the CURRENT inventory, and postings are marked scored against the CURRENT fingerprint.`,
    );
  }

  const scored: { job: Job; coverage: Coverage }[] = [];
  const unscoredJobIds: string[] = [];

  for (const c of candidatesFile.candidates) {
    const job = toJob(c);
    const rawKeywords = extractionsFile.extractions[c.jobId];
    if (rawKeywords === undefined) {
      // No entry — not the same as "extracted zero requirements". Retried
      // next run, exactly like scoreOne returning null on the API path.
      unscoredJobIds.push(c.jobId);
      continue;
    }
    // D-4a, applied here exactly as extractRequirements applies it to the
    // model's output — a Claude Code agent's extraction gets no less
    // scrutiny than the API's.
    const required = filterLocatable(rawKeywords, job.text);
    scored.push({ job, coverage: computeCoverage(required, deps.inventory) });
  }

  // Task 23's rule, unchanged: only what was genuinely scored is marked, so
  // a candidate this run never got an extraction for stays eligible.
  deps.store.markScored(
    scored.map((s) => s.job),
    fingerprint,
  );

  const { banded, belowCount } = rank(scored, deps.profile);
  const gaps: Gap[] = aggregateGaps(scored.map((s) => s.coverage));
  const usage = zeroUsage();

  const summary: RunSummary = {
    fetched: candidatesFile.summaryCounts.fetched,
    filtered: candidatesFile.summaryCounts.kept,
    droppedForRole: candidatesFile.summaryCounts.droppedForRole,
    droppedRoleTitles: candidatesFile.summaryCounts.droppedRoleTitles,
    // This path never reads or writes the "sent to Telegram" history — see
    // buildCandidates's doc comment in scripts/candidates.ts.
    alreadySent: 0,
    screened: candidatesFile.summaryCounts.screened,
    alreadyScored: candidatesFile.summaryCounts.alreadyScored,
    droppedForBudget: candidatesFile.summaryCounts.droppedForBudget,
    judged: scored.length,
    unscored: unscoredJobIds.length,
    below: belowCount,
    sourceErrors: candidatesFile.summaryCounts.sourceErrors,
    modelErrors:
      unscoredJobIds.length > 0
        ? [`${unscoredJobIds.length} candidate(s) had no extraction: ${unscoredJobIds.join(", ")}`]
        : [],
    usage,
  };

  const entry: RunLogEntry = {
    startedAt: extractionsFile.startedAt,
    finishedAt,
    via: "subscription",
    summary,
    usage,
    gaps,
    results: banded.map((s) => ({
      jobId: s.job.id,
      title: s.job.title,
      company: s.job.company,
      url: s.job.url,
      location: s.job.location,
      band: s.band,
      coverage: s.coverage,
    })),
  };

  const logPath = appendRunLog(deps.logDir, entry);
  const reportPath = appendRunReport(deps.logDir, entry);
  const runId = deps.store.recordRun(toNewRun(entry));
  deps.store.saveGaps(gaps);

  return { entry, logPath, reportPath, runId, unscoredJobIds };
}

async function main(): Promise<void> {
  const [candidatesPath, extractionsPath] = process.argv.slice(2);
  if (candidatesPath === undefined || extractionsPath === undefined) {
    throw new Error("Usage: finish-run.ts <candidates.json> <extractions.json>");
  }

  const candidatesFile = JSON.parse(readFileSync(candidatesPath, "utf8")) as CandidatesFile;
  const extractionsFile = JSON.parse(readFileSync(extractionsPath, "utf8")) as ExtractionsFile;

  const here = (p: string) => new URL(p, import.meta.url);
  const profile = loadProfile(
    readFileSync(here("../../about-me.md"), "utf8"),
    readFileSync(here("../config/profile.yaml"), "utf8"),
  );
  const inventory = loadKeywords(readFileSync(here("../config/keywords.yaml"), "utf8"));
  const store = openSeenStore(here("../seen.sqlite").pathname);
  const logDir = here("../logs").pathname;

  try {
    const { entry, logPath, reportPath, runId, unscoredJobIds } = await runFinish(
      { inventory, profile, store, logDir },
      candidatesFile,
      extractionsFile,
    );

    console.log(
      `finish-run: run #${runId} — ${entry.results.length} postings scored, ` +
        `${unscoredJobIds.length} unscored (no extraction), ${entry.gaps.length} gap keyword(s).`,
    );
    console.log(`finish-run: log  -> ${logPath}`);
    console.log(`finish-run: report -> ${reportPath}`);
    console.log("");
    console.log("Top postings by coverage:");
    const top = [...entry.results]
      .sort((a, b) => b.coverage.percent - a.coverage.percent)
      .slice(0, 10);
    for (const r of top) {
      console.log(`  ${r.coverage.percent}%  ${r.title} · ${r.company}`);
    }
  } finally {
    store.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error(`finish-run: ${(error as Error).message}`);
    process.exitCode = 1;
  });
}
