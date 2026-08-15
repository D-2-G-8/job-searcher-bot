import { Bot } from "grammy";
import type { RunDeps, RunOutcome } from "../run.ts";
import { runSearch } from "../run.ts";
import type { Gap } from "../pipeline/gaps.ts";
import type { Job, ScoredJob } from "../pipeline/types.ts";
import type { SeenStore } from "../store/seen.ts";
import { formatCard, formatGaps, formatSummary } from "./format.ts";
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
  await deps.sendCard(formatSummary(summary, delivered.length, failedDeliveries));

  // Only the cards that actually delivered — never mark an undelivered card as
  // sent, but never discard a delivered one either. `/search all` deliberately
  // leaves the history untouched regardless.
  if (!opts.includeSeen && delivered.length > 0) {
    deps.markSent(delivered.map((s) => s.job));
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

export function createBot(deps: BotDeps): Bot {
  const bot = new Bot(deps.token);
  let running = false;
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
  bot.command("gaps", (ctx) =>
    ctx.reply(
      lastGaps === null
        ? "No run yet — use /search first, then /gaps reports what it found missing."
        : formatGaps(lastGaps, GAPS_SHOWN),
    ),
  );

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
