import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { loadEnv } from "./config/env.ts";
import { loadKeywords } from "./keywords/loadKeywords.ts";
import { loadProfile } from "./profile/loadProfile.ts";
import { loadSources } from "./sources/registry.ts";
import { openSeenStore } from "./store/seen.ts";
import { createBot } from "./telegram/bot.ts";
import type { MessagesClient } from "./pipeline/extract.ts";

const here = (p: string) => new URL(p, import.meta.url);

const env = loadEnv(process.env);

// about-me.md lives one directory above the repository root. If it is ever
// copied into the repo, this is the only line that changes.
const profile = loadProfile(
  readFileSync(here("../../about-me.md"), "utf8"),
  readFileSync(here("../config/profile.yaml"), "utf8"),
);
const inventory = loadKeywords(readFileSync(here("../config/keywords.yaml"), "utf8"));
const sources = loadSources(readFileSync(here("../config/sources.yaml"), "utf8"));

const store = openSeenStore(here("../seen.sqlite").pathname);
// The spec requires model errors and rate limits to be retried with backoff.
// The Anthropic SDK already does this (`maxRetries` defaults to 2, covering
// 429s and 5xxs) — deliberately not overridden here, and deliberately not
// reimplemented as a second retry stack elsewhere in this codebase.
const client = new Anthropic({ apiKey: env.anthropicApiKey }) as unknown as MessagesClient;

// A run currently produces one line at boot and nothing while it works — the
// owner running `npm start` in a terminal cannot tell a live run from a hung
// one. Every stage label reaches this hook (including the per-posting
// "Scoring postings… N/M · ..." updates), but only the FIRST label of each
// distinct kind is printed: the per-posting messages all share the same
// shape once their numbers are stripped, so printing only on a shape change
// gives one line per stage and never one line per posting.
let lastStageShape: string | null = null;
function logStageToTerminal(label: string): void {
  const shape = label.replace(/[\d.]+/g, "#");
  if (shape === lastStageShape) return;
  lastStageShape = shape;
  console.log(`[search] ${label}`);
}

const bot = createBot({
  token: env.telegramBotToken,
  allowedChatId: env.allowedChatId,
  runDeps: { sources, profile, inventory, store, client },
  store,
  onStage: logStageToTerminal,
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void (async () => {
      // Await the stop before closing the store — a search still in flight
      // must finish being told to stop before its database handle is closed
      // out from under it.
      await bot.stop();
      store.close();
    })();
  });
}

console.log(
  `Loaded ${profile.bullets.length} experience bullets, ${inventory.all.length} keywords ` +
    `and ${sources.length} source(s). Listening…`,
);
await bot.start();
