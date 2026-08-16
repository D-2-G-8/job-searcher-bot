import { Bot } from "grammy";
import type { RunDeps, RunOutcome } from "../run.ts";
import { runSearch } from "../run.ts";
import type { Gap } from "../pipeline/gaps.ts";
import { suggestForGaps, type Suggestion } from "../pipeline/suggest.ts";
import type { Job, ScoredJob } from "../pipeline/types.ts";
import type { SeenStore } from "../store/seen.ts";
import { createUsageMeter, type UsageTotals } from "../usage/meter.ts";
import { formatCard, formatGaps, formatSuggestions, formatSummary, formatUsageLine } from "./format.ts";
import { createProgress, type Progress } from "./progress.ts";

const GAPS_SHOWN = 20;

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
}

export async function handleSearch(
  deps: SearchDeps,
  opts: { includeSeen: boolean },
): Promise<void> {
  await deps.progress.start("🔍 Searching…");

  const { sent, summary, gaps } = await deps.run({
    includeSeen: opts.includeSeen,
    onStage: (label) => {
      deps.onStage?.(label);
      void deps.progress.update(`🔍 ${label}`);
    },
  });

  // The run is over, so there is no further update() coming: force through
  // whatever the last progress edit was throttled out of, so the message
  // reaches a terminal state instead of freezing mid-run (see progress.ts).
  await deps.progress.flush();

  deps.recordUsage(summary.usage);
  deps.setGaps(gaps);
  deps.setDroppedRoleTitles?.(summary.droppedRoleTitles);

  // Per-card, not all-or-nothing: a single failed `ctx.reply` must not abort
  // the run and cost every remaining card its match. Each card's failure is
  // collected instead, so the rest still deliver and mark as sent.
  const delivered: ScoredJob[] = [];
  let failedDeliveries = 0;
  for (const scored of sent) {
    try {
      await deps.sendCard(formatCard(scored));
      delivered.push(scored);
    } catch {
      failedDeliveries += 1;
    }
  }
  // Same discipline as the per-card loop above: the summary is the last thing
  // this run sends, so a failure here has nothing further to report to — but
  // it must not propagate and abort the function before markSent runs below,
  // or cards that already delivered would silently go unmarked.
  try {
    await deps.sendCard(formatSummary(summary, delivered.length, failedDeliveries));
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
}

const HELP = [
  "/search — score new postings and send the matches",
  "/search all — send the current top matches, ignoring history",
  "/gaps — keywords postings demanded that your resume does not claim",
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
