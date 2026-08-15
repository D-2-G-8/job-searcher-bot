import { Bot } from "grammy";
import type { RunDeps, RunOutcome } from "../run.ts";
import { runSearch } from "../run.ts";
import type { Gap } from "../pipeline/gaps.ts";
import { suggestForGaps, type Suggestion } from "../pipeline/suggest.ts";
import type { Job, ScoredJob } from "../pipeline/types.ts";
import type { Lang } from "../profile/types.ts";
import type { SeenStore } from "../store/seen.ts";
import { formatCard, formatGaps, formatSuggestions, formatSummary } from "./format.ts";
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
}

export async function handleSearch(
  deps: SearchDeps,
  opts: { includeSeen: boolean },
): Promise<void> {
  await deps.progress.start("🔍 Searching…");

  const { sent, summary, gaps } = await deps.run({
    includeSeen: opts.includeSeen,
    onStage: (label) => void deps.progress.update(`🔍 ${label}`),
  });

  deps.setGaps(gaps);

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
}

const HELP = [
  "/search — score new postings and send the matches",
  "/search all — send the current top matches, ignoring history",
  "/gaps — keywords postings demanded that your resume does not claim",
  "/status — how many postings have been sent so far",
  "/reset — clear the history so everything counts as new",
  "/help — this list",
].join("\n");

// No config field carries a target language for suggestion wording today —
// `profile.target` is free text about the role, not a language tag, and
// `config/profile.yaml` has nothing else that names one. Default to English:
// it is the language `about-me.md`'s `en` column and every posting this bot
// scores are already written in.
const SUGGESTION_LANGUAGE: Lang = "en";

export function createBot(deps: BotDeps): Bot {
  const bot = new Bot(deps.token);
  let running = false;
  let suggesting = false;
  let lastGaps: Gap[] | null = null;

  bot.use(async (ctx, next) => {
    if (!isAllowed(ctx.chat?.id, deps.allowedChatId)) {
      if (ctx.chat) await ctx.reply(`This bot is private. Your chat id is ${ctx.chat.id}.`);
      return;
    }
    await next();
  });

  bot.command("help", (ctx) => ctx.reply(HELP));
  bot.command("status", (ctx) =>
    ctx.reply(`Postings recorded as sent: ${deps.store.count()}`),
  );
  bot.command("reset", (ctx) => {
    deps.store.reset();
    return ctx.reply("History cleared — every posting counts as new again.");
  });
  bot.command("gaps", async (ctx) => {
    // Same guard as /search (D-16): two concurrent /gaps must not both fire a
    // model call.
    if (suggesting) {
      await ctx.reply("Already generating suggestions — wait for that to finish.");
      return;
    }
    suggesting = true;
    try {
      await handleGaps({
        gaps: lastGaps,
        suggest: (gaps) =>
          suggestForGaps(deps.runDeps.client, gaps, deps.runDeps.profile.bullets, SUGGESTION_LANGUAGE),
        sendCard: async (text) => {
          await ctx.reply(text, { link_preview_options: { is_disabled: true } });
        },
      });
    } finally {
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
            lastGaps = gaps;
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
