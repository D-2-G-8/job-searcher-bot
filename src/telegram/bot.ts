import { Bot } from "grammy";
import type { RunDeps, RunOutcome } from "../run.ts";
import { runSearch } from "../run.ts";
import type { Gap } from "../pipeline/gaps.ts";
import { suggestForGaps, type Suggestion } from "../pipeline/suggest.ts";
import type { Job, RunLogEntry, ScoredJob } from "../pipeline/types.ts";
import type { NewRun, SeenStore } from "../store/seen.ts";
import { appendRunLog, appendRunReport, runLogPath } from "../store/runLog.ts";
import { createUsageMeter, type UsageTotals } from "../usage/meter.ts";
import { formatCard, formatGaps, formatLastRun, formatSuggestions, formatSummary, formatUsageLine } from "./format.ts";
import { createProgress, type Progress } from "./progress.ts";

const GAPS_SHOWN = 20;
const LAST_RUN_SHOWN = 20;

/**
 * Task 23: the single place that turns a run's outcome into the record kept
 * on disk. Both sinks are built from this one object — appendRunLog writes
 * it whole, and the database write below derives its narrower row set from
 * the same value, never from re-reading either sink.
 */
function buildRunLogEntry(params: {
  startedAt: string;
  finishedAt: string;
  summary: RunOutcome["summary"];
  gaps: Gap[];
  scored: ScoredJob[];
}): RunLogEntry {
  return {
    startedAt: params.startedAt,
    finishedAt: params.finishedAt,
    // Task 24: this is the paid path — the Telegram bot only ever runs
    // /search against the live API. scripts/finish-run.ts sets "subscription".
    via: "api",
    summary: params.summary,
    usage: params.summary.usage,
    gaps: params.gaps,
    results: params.scored.map((s) => ({
      jobId: s.job.id,
      title: s.job.title,
      company: s.job.company,
      url: s.job.url,
      location: s.job.location,
      band: s.band,
      coverage: s.coverage,
    })),
  };
}

/** The database's copy omits `location` (not in the schema; the JSONL file
 * carries it), `gaps` (already persisted separately via saveGaps/loadGaps,
 * which /gaps already depends on) and `via` (not in the `runs` table schema —
 * the JSONL/report files are where "why did this run cost nothing" is read).
 *
 * Exported (Task 24) so `scripts/finish-run.ts` — the subscription path's
 * equivalent of `handleSearch` — builds its database row with this exact
 * mapping instead of a second, independently-written copy of it. */
export function toNewRun(entry: RunLogEntry): NewRun {
  return {
    startedAt: entry.startedAt,
    finishedAt: entry.finishedAt,
    summary: entry.summary,
    usage: entry.usage,
    results: entry.results.map((r) => ({
      jobId: r.jobId,
      title: r.title,
      company: r.company,
      url: r.url,
      percent: r.coverage.percent,
      band: r.band,
      coverage: r.coverage,
    })),
  };
}

export function isAllowed(chatId: number | undefined, allowed: number): boolean {
  return chatId === allowed;
}

export interface SearchDeps {
  run: (opts: { includeSeen: boolean; onStage: (l: string) => void }) => Promise<RunOutcome>;
  sendCard: (text: string) => Promise<void>;
  progress: Progress;
  markSent: (jobs: Job[]) => void;
  setGaps: (gaps: Gap[]) => void;
  /** Records this run's usage once it is over — runSearch itself never does
   * this (mirrors markSent: delivery/persistence is the bot's job). */
  recordUsage: (usage: UsageTotals) => void;
  /** Optional hook so a run is visible wherever it was launched from, not
   * only in Telegram — index.ts wires this to a terminal logger. */
  onStage?: (label: string) => void;
  /** Optional hook so /status can list the role filter's most recently
   * dropped titles (spec D-20) without handleSearch owning where they live. */
  setDroppedRoleTitles?: (titles: string[]) => void;
  /** Task 23, primary sink: appends one JSONL line holding every posting
   * this run scored — the entire product of the run's spend — to a file on
   * the owner's disk, readable without the bot running. Returns the path
   * written. */
  appendRunLog: (entry: RunLogEntry) => string;
  appendRunReport: (entry: RunLogEntry) => string;
  /** Task 23, database sink: the same run, so the bot can use it (`/last`,
   * and any later feature that wants history) after a restart. */
  recordRun: (r: NewRun) => number;
}

export async function handleSearch(
  deps: SearchDeps,
  opts: { includeSeen: boolean },
): Promise<void> {
  await deps.progress.start("🔍 Searching…");

  const startedAt = new Date().toISOString();
  const { sent, scored, summary, gaps } = await deps.run({
    includeSeen: opts.includeSeen,
    onStage: (label) => {
      deps.onStage?.(label);
      void deps.progress.update(`🔍 ${label}`);
    },
  });
  const finishedAt = new Date().toISOString();

  // The run is over, so there is no further update() coming: force through
  // whatever the last progress edit was throttled out of, so the message
  // reaches a terminal state instead of freezing mid-run (see progress.ts).
  await deps.progress.flush();

  deps.recordUsage(summary.usage);
  deps.setGaps(gaps);
  deps.setDroppedRoleTitles?.(summary.droppedRoleTitles);

  // Two sinks, one in-memory value: everything this run scored — including
  // every posting below the band — is the entire product of the spend, and
  // it must be written before delivery so a crash mid-delivery still leaves
  // it on disk. Neither sink failing may abort the run: a posting the owner
  // could have applied to must not be lost because a disk was full.
  const entry = buildRunLogEntry({ startedAt, finishedAt, summary, gaps, scored });
  const sinkErrors: string[] = [];
  try {
    deps.appendRunLog(entry);
  } catch (error) {
    sinkErrors.push(`run log file: ${(error as Error).message}`);
  }
  // Its own try: the readable report failing must be reported as itself, not
  // as the JSONL failing — the JSONL is the record that matters, and blaming
  // it for a formatting bug would send the owner looking in the wrong place.
  try {
    deps.appendRunReport(entry);
  } catch (error) {
    sinkErrors.push(`run report file: ${(error as Error).message}`);
  }
  try {
    deps.recordRun(toNewRun(entry));
  } catch (error) {
    sinkErrors.push(`run log database: ${(error as Error).message}`);
  }
  // Reported through the same channel the summary already renders — a sink
  // failure is not silent, but it also does not get a bespoke UI path.
  const summaryToSend =
    sinkErrors.length > 0 ? { ...summary, modelErrors: [...summary.modelErrors, ...sinkErrors] } : summary;

  // Per-card, not all-or-nothing: a single failed `ctx.reply` must not abort
  // the run and cost every remaining card its match. Each card's failure is
  // collected instead, so the rest still deliver and mark as sent.
  const delivered: ScoredJob[] = [];
  let failedDeliveries = 0;
  for (const s of sent) {
    try {
      await deps.sendCard(formatCard(s));
      delivered.push(s);
    } catch {
      failedDeliveries += 1;
    }
  }
  // Same discipline as the per-card loop above: the summary is the last thing
  // this run sends, so a failure here has nothing further to report to — but
  // it must not propagate and abort the function before markSent runs below,
  // or cards that already delivered would silently go unmarked.
  try {
    await deps.sendCard(formatSummary(summaryToSend, delivered.length, failedDeliveries));
  } catch {
    // Nothing left to notify the owner with; the delivery channel itself is
    // what failed. Fall through so delivered cards are still marked sent.
  }

  // Only the cards that actually delivered — never mark an undelivered card as
  // sent, but never discard a delivered one either. `/search all` deliberately
  // leaves the history untouched regardless.
  if (!opts.includeSeen && delivered.length > 0) {
    deps.markSent(delivered.map((s) => s.job));
  }
}

export interface GapsDeps {
  gaps: Gap[] | null;
  suggest: (gaps: Gap[]) => Promise<Suggestion[]>;
  sendCard: (text: string) => Promise<void>;
}

/**
 * Spec D-16: suggestion generation is on demand — one model call, and only
 * when there is something to explain. A suggester failure must not swallow
 * the counts the owner already got: they were sent before the model call and
 * stay sent regardless of how the call goes.
 */
export async function handleGaps(deps: GapsDeps): Promise<void> {
  if (deps.gaps === null) {
    await deps.sendCard("No run yet — use /search first, then /gaps reports what it found missing.");
    return;
  }

  await deps.sendCard(formatGaps(deps.gaps, GAPS_SHOWN));
  if (deps.gaps.length === 0) return;

  try {
    const suggestions = await deps.suggest(deps.gaps);
    await deps.sendCard(formatSuggestions(suggestions));
  } catch (error) {
    await deps.sendCard(`Could not generate suggestions: ${(error as Error).message}`);
  }
}

export interface BotDeps {
  token: string;
  allowedChatId: number;
  runDeps: RunDeps;
  store: SeenStore;
  /** Optional hook forwarded to every /search run so its stage labels are
   * also visible somewhere other than Telegram (index.ts: the terminal). */
  onStage?: (label: string) => void;
  /** Task 23: where run logs are appended, one JSONL file per day. Passed
   * through so `/last` can point at the exact file a run landed in. */
  logDir: string;
}

const HELP = [
  "/search — score new postings and send the matches",
  "/search all — send the current top matches, ignoring history",
  "/gaps — keywords postings demanded that your resume does not claim",
  "/last — the most recent run's cost and every posting it scored",
  "/status — how many postings have been sent, and how many scored, so far",
  "/reset — clear the history so everything counts as new and unscored",
  "/help — this list",
].join("\n");

export function createBot(deps: BotDeps): Bot {
  const bot = new Bot(deps.token);
  let running = false;
  let suggesting = false;
  let lastDroppedRoleTitles: string[] = [];

  bot.use(async (ctx, next) => {
    if (!isAllowed(ctx.chat?.id, deps.allowedChatId)) {
      // Logged too: a command from the wrong chat is otherwise indistinguishable
      // from a bot that never received it.
      deps.onStage?.(`ignored a message from chat ${ctx.chat?.id ?? "unknown"}`);
      if (ctx.chat) await ctx.reply(`This bot is private. Your chat id is ${ctx.chat.id}.`);
      return;
    }
    // Every accepted command is announced before it runs. Without this a
    // command that produces no visible reply — /gaps with nothing stored, say —
    // looks identical in the terminal to a bot that never got the message, and
    // there is no way to tell the two apart from the outside.
    const text = ctx.message?.text;
    if (text !== undefined && text.startsWith("/")) deps.onStage?.(`command ${text}`);
    await next();
  });

  bot.command("help", (ctx) => ctx.reply(HELP));
  bot.command("status", (ctx) => {
    const lines = [
      `Postings recorded as sent: ${deps.store.count()} · ` +
        `scored: ${deps.store.scoredCount()}`,
      `Lifetime spend: ${formatUsageLine(deps.store.lifetimeUsage())}`,
    ];
    // Spec D-20: the role filter's drops are auditable by reading, not by
    // noticing an absence — an over-broad pattern shows up here.
    if (lastDroppedRoleTitles.length > 0) {
      lines.push(`Recently dropped for wrong profession: ${lastDroppedRoleTitles.join(", ")}`);
    }
    return ctx.reply(lines.join("\n"));
  });
  bot.command("last", (ctx) => {
    const run = deps.store.lastRun();
    if (run === null) {
      return ctx.reply("No run recorded yet — use /search first.");
    }
    return ctx.reply(formatLastRun(run, runLogPath(deps.logDir, run.startedAt), LAST_RUN_SHOWN), {
      link_preview_options: { is_disabled: true },
    });
  });
  bot.command("reset", (ctx) => {
    deps.store.reset();
    return ctx.reply(
      "History cleared — every posting counts as new and unscored again.",
    );
  });
  bot.command("gaps", async (ctx) => {
    // Same guard as /search (D-16): two concurrent /gaps must not both fire a
    // model call.
    if (suggesting) {
      await ctx.reply("Already generating suggestions — wait for that to finish.");
      return;
    }
    suggesting = true;
    // /gaps costs real money (spec D-16's model call) and the owner asked to
    // see what she is spending — the same discipline handleSearch already
    // gets, via the same meter -> store.recordUsage path.
    const meter = createUsageMeter();
    try {
      await handleGaps({
        gaps: deps.store.loadGaps(),
        suggest: (gaps) =>
          suggestForGaps(
            deps.runDeps.client,
            gaps,
            deps.runDeps.profile.bullets,
            deps.runDeps.profile.language,
            meter,
          ),
        sendCard: async (text) => {
          await ctx.reply(text, { link_preview_options: { is_disabled: true } });
        },
      });
    } finally {
      deps.store.recordUsage(meter.totals());
      suggesting = false;
    }
  });

  bot.command("search", async (ctx) => {
    if (running) {
      await ctx.reply("A search is already running — wait for it to finish.");
      return;
    }
    running = true;
    const includeSeen = ctx.match.trim().toLowerCase() === "all";
    try {
      await handleSearch(
        {
          run: (o) => runSearch(deps.runDeps, o),
          sendCard: async (text) => {
            await ctx.reply(text, { link_preview_options: { is_disabled: true } });
          },
          progress: createProgress(
            async (text) => (await ctx.reply(text)).message_id,
            async (id, text) => {
              await ctx.api.editMessageText(ctx.chat.id, id, text);
            },
          ),
          markSent: (jobs) => deps.store.markSent(jobs),
          setGaps: (gaps) => {
            deps.store.saveGaps(gaps);
          },
          recordUsage: (usage) => deps.store.recordUsage(usage),
          onStage: deps.onStage,
          setDroppedRoleTitles: (titles) => {
            lastDroppedRoleTitles = titles;
          },
          appendRunLog: (entry) => appendRunLog(deps.logDir, entry),
          appendRunReport: (entry) => appendRunReport(deps.logDir, entry),
          recordRun: (r) => deps.store.recordRun(r),
        },
        { includeSeen },
      );
    } catch (error) {
      await ctx.reply(`Search failed: ${(error as Error).message}`);
    } finally {
      running = false;
    }
  });

  return bot;
}
