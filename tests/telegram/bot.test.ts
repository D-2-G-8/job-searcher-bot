import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createBot, handleGaps, handleSearch, isAllowed } from "../../src/telegram/bot.ts";
import { formatGaps } from "../../src/telegram/format.ts";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";
import { openSeenStore } from "../../src/store/seen.ts";
import type { ScoredJob } from "../../src/pipeline/types.ts";
import type { Suggestion } from "../../src/pipeline/suggest.ts";

function tempLogDir(): string {
  return mkdtempSync(join(tmpdir(), "runlog-"));
}

describe("isAllowed", () => {
  it("accepts the configured chat", () => expect(isAllowed(12345, 12345)).toBe(true));
  it("rejects any other chat", () => expect(isAllowed(999, 12345)).toBe(false));
  it("rejects an absent chat id", () => expect(isAllowed(undefined, 12345)).toBe(false));
});

describe("formatGaps", () => {
  it("lists the most demanded missing keywords with their posting counts", () => {
    const text = formatGaps([{ keyword: "Rust", postings: 12 }, { keyword: "Go", postings: 5 }], 10);
    expect(text).toContain("Rust");
    expect(text).toContain("12");
    expect(text).toContain("Go");
  });

  it("caps the list at the limit and says how many were left out", () => {
    const gaps = Array.from({ length: 30 }, (_, i) => ({ keyword: `kw-${i}`, postings: 30 - i }));
    const text = formatGaps(gaps, 10);
    expect(text).toContain("kw-0");
    expect(text).not.toContain("kw-25");
    expect(text).toContain("20 more");
  });

  it("says so plainly when there are no gaps", () => {
    expect(formatGaps([], 10)).toContain("No gaps");
  });
});

const scored: ScoredJob = {
  job: {
    id: "s:1", sourceId: "s", title: "Staff Software Engineer", company: "Anthropic",
    location: "San Francisco, CA", locationTags: ["usa"], url: "https://example.com/1",
    text: "t", language: "en", departments: [], updatedAt: "2026-08-01T00:00:00Z",
  },
  coverage: { required: ["Kafka"], matched: [{ required: "Kafka", creditedTo: "Kafka", via: "exact" }], missing: [], percent: 100 },
  band: "apply",
};

const scored2: ScoredJob = {
  ...scored,
  job: { ...scored.job, id: "s:2", url: "https://example.com/2" },
};

const summary = {
  fetched: 1, filtered: 1, droppedForRole: 0, droppedRoleTitles: [], alreadySent: 0, screened: 1, droppedForBudget: 0,
  judged: 1, unscored: 0, below: 0, sourceErrors: [], modelErrors: [],
  usage: {
    calls: 0,
    callsWithoutUsage: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
  },
};

function harness(over: Record<string, unknown> = {}) {
  const sendCard = vi.fn(async (_text: string) => {});
  const markSent = vi.fn();
  const setGaps = vi.fn();
  const recordUsage = vi.fn();
  const setDroppedRoleTitles = vi.fn();
  const appendRunLog = vi.fn((_entry: unknown) => "/tmp/runs-2026-08-16.jsonl");
  const recordRun = vi.fn((_r: unknown) => 1);
  return {
    sendCard, markSent, setGaps, recordUsage, setDroppedRoleTitles, appendRunLog, recordRun,
    deps: {
      run: vi.fn(async () => ({
        sent: [scored],
        scored: [scored],
        summary,
        gaps: [{ keyword: "Rust", postings: 3 }],
      })),
      sendCard,
      progress: {
        start: vi.fn(async () => {}),
        update: vi.fn(async () => {}),
        flush: vi.fn(async () => {}),
      },
      markSent,
      setGaps,
      recordUsage,
      setDroppedRoleTitles,
      appendRunLog,
      recordRun,
      ...over,
    },
  };
}

describe("handleSearch", () => {
  it("sends one card per match and then the summary", async () => {
    const { deps, sendCard } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect(sendCard).toHaveBeenCalledTimes(2);
  });

  it("records postings as sent only after their card was delivered", async () => {
    const { deps, markSent } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect(markSent).toHaveBeenCalledWith([scored.job]);
  });

  it("does not record anything as sent when delivery fails — a per-card failure is collected, not thrown", async () => {
    const attempts: string[] = [];
    const sendCard = vi.fn(async (text: string) => {
      attempts.push(text);
      if (attempts.length === 1) throw new Error("Telegram unavailable");
    });
    const { deps, markSent } = harness({ sendCard });

    // No longer rejects: a failed card must not abort the run.
    await handleSearch(deps as any, { includeSeen: false });

    expect(markSent).not.toHaveBeenCalled();
    // The card attempt, then the summary — sent despite the card failure.
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toContain("Could not deliver 1 card");
  });

  it("delivers and marks only the cards that actually succeeded when one of several fails", async () => {
    const sendCard = vi.fn(async (text: string) => {
      if (text.includes(scored.job.url)) throw new Error("rate limited");
    });
    const { deps, markSent } = harness({
      run: vi.fn(async () => ({ sent: [scored, scored2], scored: [scored, scored2], summary, gaps: [] })),
      sendCard,
    });

    await handleSearch(deps as any, { includeSeen: false });

    // scored's card failed and must not be marked sent; scored2's delivered
    // and must be — never all-or-nothing.
    expect(markSent).toHaveBeenCalledWith([scored2.job]);
    // card 1 (failed) + card 2 (delivered) + summary
    expect(sendCard).toHaveBeenCalledTimes(3);
  });

  it("stores the run's gaps so /gaps can report them without re-running", async () => {
    const { deps, setGaps } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect(setGaps).toHaveBeenCalledWith([{ keyword: "Rust", postings: 3 }]);
  });

  it("stores the run's dropped role titles so /status can list them (D-20)", async () => {
    const { deps, setDroppedRoleTitles } = harness({
      run: vi.fn(async () => ({
        sent: [scored],
        scored: [scored],
        summary: { ...summary, droppedForRole: 2, droppedRoleTitles: ["Account Executive", "Product Manager"] },
        gaps: [],
      })),
    });
    await handleSearch(deps as any, { includeSeen: false });
    expect(setDroppedRoleTitles).toHaveBeenCalledWith(["Account Executive", "Product Manager"]);
  });

  it("skips the seen store when running /search all", async () => {
    const { deps, markSent } = harness();
    await handleSearch(deps as any, { includeSeen: true });
    expect((deps.run as any).mock.calls[0][0].includeSeen).toBe(true);
    expect(markSent).not.toHaveBeenCalled();
  });

  it("still sends the summary when nothing matched", async () => {
    const { deps, sendCard } = harness({
      run: vi.fn(async () => ({ sent: [], scored: [], summary: { ...summary, below: 5 }, gaps: [] })),
    });
    await handleSearch(deps as any, { includeSeen: false });
    expect(sendCard).toHaveBeenCalledTimes(1);
    expect(sendCard.mock.calls[0]![0]).toContain("Nothing cleared the bar");
  });

  it("flushes the progress message once the run is over, so a throttled final state is not left frozen", async () => {
    const { deps } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect((deps.progress as any).flush).toHaveBeenCalledTimes(1);
  });

  it("records the run's usage once, after the run returns", async () => {
    const { deps, recordUsage } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(recordUsage).toHaveBeenCalledWith(summary.usage);
  });

  it("forwards each stage label to an external onStage hook, alongside the Telegram progress update", async () => {
    const labels: string[] = [];
    const run = vi.fn(async (opts: { onStage: (l: string) => void }) => {
      opts.onStage("Fetching postings…");
      opts.onStage("Scoring postings… 1/1 · 0 in / 0 out · ~$0.00");
      return { sent: [scored], scored: [scored], summary, gaps: [] };
    });
    const { deps } = harness({ run, onStage: (l: string) => labels.push(l) });
    await handleSearch(deps as any, { includeSeen: false });
    expect(labels).toEqual(["Fetching postings…", "Scoring postings… 1/1 · 0 in / 0 out · ~$0.00"]);
  });

  it("still marks delivered cards as sent even when the summary itself fails to send", async () => {
    const sendCard = vi.fn(async (text: string) => {
      if (text.startsWith("Fetched")) throw new Error("Telegram unavailable");
    });
    const { deps, markSent } = harness({ sendCard });

    // The summary send failing must not abort the run before markSent runs —
    // the same discipline the per-card loop above already gets.
    await expect(handleSearch(deps as any, { includeSeen: false })).resolves.toBeUndefined();

    expect(markSent).toHaveBeenCalledWith([scored.job]);
  });

  it("writes both sinks once, before delivery, with every scored posting — not only the ones sent (Task 23)", async () => {
    const order: string[] = [];
    const appendRunLog = vi.fn((_entry: unknown) => {
      order.push("appendRunLog");
      return "/tmp/runs-2026-08-16.jsonl";
    });
    const recordRun = vi.fn((_r: unknown) => {
      order.push("recordRun");
      return 1;
    });
    const sendCard = vi.fn(async (_text: string) => {
      order.push("sendCard");
    });
    const belowJob: ScoredJob = { ...scored2, band: "below", coverage: { ...scored2.coverage, percent: 10 } };
    const { deps } = harness({
      appendRunLog,
      recordRun,
      sendCard,
      run: vi.fn(async () => ({ sent: [scored], scored: [scored, belowJob], summary, gaps: [] })),
    });

    await handleSearch(deps as any, { includeSeen: false });

    expect(appendRunLog).toHaveBeenCalledTimes(1);
    expect(recordRun).toHaveBeenCalledTimes(1);
    // Both sinks ran before any card was delivered.
    expect(order.slice(0, 2)).toEqual(expect.arrayContaining(["appendRunLog", "recordRun"]));
    expect(order.indexOf("sendCard")).toBeGreaterThan(1);

    const entry = appendRunLog.mock.calls[0]![0] as any;
    // The below-band posting is in the entry even though it was never sent.
    expect(entry.results.map((r: any) => r.jobId)).toEqual([scored.job.id, belowJob.job.id]);
    expect(entry.results.find((r: any) => r.jobId === belowJob.job.id).band).toBe("below");

    const dbRun = recordRun.mock.calls[0]![0] as any;
    expect(dbRun.results.map((r: any) => r.jobId)).toEqual([scored.job.id, belowJob.job.id]);
  });

  it("a run-log sink failure is reported in the summary but does not stop delivery (Task 23)", async () => {
    const appendRunLog = vi.fn(() => {
      throw new Error("ENOSPC: no space left on device");
    });
    const { deps, sendCard, markSent } = harness({ appendRunLog });

    await handleSearch(deps as any, { includeSeen: false });

    // Delivery and marking-as-sent still happened despite the sink failure.
    expect(markSent).toHaveBeenCalledWith([scored.job]);
    const summaryText = sendCard.mock.calls.at(-1)![0] as string;
    expect(summaryText).toContain("ENOSPC");
  });

  it("a database sink failure is likewise reported and does not stop delivery (Task 23)", async () => {
    const recordRun = vi.fn(() => {
      throw new Error("database is locked");
    });
    const { deps, sendCard, markSent } = harness({ recordRun });

    await handleSearch(deps as any, { includeSeen: false });

    expect(markSent).toHaveBeenCalledWith([scored.job]);
    const summaryText = sendCard.mock.calls.at(-1)![0] as string;
    expect(summaryText).toContain("database is locked");
  });
});

function gapsHarness(over: Record<string, unknown> = {}) {
  const sendCard = vi.fn(async (_text: string) => {});
  const suggest = vi.fn(async (_gaps: unknown) => [] as Suggestion[]);
  return {
    sendCard,
    suggest,
    deps: {
      gaps: [{ keyword: "Rust", postings: 3 }],
      suggest,
      sendCard,
      ...over,
    },
  };
}

describe("handleGaps", () => {
  it("says so and makes no model call before any run", async () => {
    const { deps, suggest, sendCard } = gapsHarness({ gaps: null });
    await handleGaps(deps as any);
    expect(suggest).not.toHaveBeenCalled();
    expect(sendCard).toHaveBeenCalledTimes(1);
    expect(sendCard.mock.calls[0]![0]).toContain("No run yet");
  });

  it("reports the counts and then the suggestions after a run", async () => {
    const suggestion: Suggestion = {
      keyword: "Rust",
      verdict: "absent",
      wording: null,
      fromBullet: null,
    };
    const { deps, sendCard } = gapsHarness({ suggest: vi.fn(async () => [suggestion]) });

    await handleGaps(deps as any);

    expect(sendCard).toHaveBeenCalledTimes(2);
    expect(sendCard.mock.calls[0]![0]).toContain("Rust");
    expect(sendCard.mock.calls[0]![0]).toContain("3");
    expect(sendCard.mock.calls[1]![0]).toContain("Not in your experience");
  });

  it("still reports the counts when the suggester fails", async () => {
    const { deps, sendCard } = gapsHarness({
      suggest: vi.fn().mockRejectedValue(new Error("network down")),
    });

    await expect(handleGaps(deps as any)).resolves.toBeUndefined();

    expect(sendCard.mock.calls[0]![0]).toContain("Rust");
    expect(sendCard.mock.calls[1]![0]).toContain("network down");
  });

  it("makes no model call when the last run found no gaps to explain (D-16)", async () => {
    const { deps, suggest, sendCard } = gapsHarness({ gaps: [] });
    await handleGaps(deps as any);
    expect(suggest).not.toHaveBeenCalled();
    expect(sendCard).toHaveBeenCalledTimes(1);
  });
});

// createBot wires real grammy commands together — these tests drive the bot
// through `handleUpdate` with the Telegram API intercepted at the transport
// layer (grammy's `api.config.use`), so no network call happens and the
// actual command wiring is what's under test, not a mock of it.
describe("createBot", () => {
  const inventory = loadKeywords(`
clusters:
  - name: core
    keywords: [Kafka]
aliases: {}
`);

  function fakeProfile(language: "en" | "ru" = "en") {
    return {
      bullets: [{ company: "Acme", en: "Built Kafka pipelines.", ru: "Строил пайплайны Kafka." }],
      target: "t",
      stopWords: [],
      excludedDepartments: [],
      excludedRoles: [],
      excludedRolesStrict: [],
      screenFloor: 3,
      thresholds: { apply: 95, close: 80 },
      topN: 10,
      maxJudge: 30,
      language,
    } as any;
  }

  function rawJob(id: string, title = `Role ${id}`) {
    return {
      id,
      title,
      location: "Remote",
      url: `https://example.com/${id}`,
      contentHtml: "<p>Kafka</p>",
      departments: [],
      updatedAt: "2026-08-01T00:00:00Z",
    };
  }

  function harnessBot(
    profileOverride?: ReturnType<typeof fakeProfile>,
    jobs: ReturnType<typeof rawJob>[] = [rawJob("1")],
  ) {
    const parse = vi
      .fn()
      .mockResolvedValue({ parsed_output: { suggestions: [] }, stop_reason: "stop" });
    const store = openSeenStore(":memory:");
    const logDir = tempLogDir();
    const bot = createBot({
      token: "123:FAKE",
      allowedChatId: 5,
      store,
      logDir,
      runDeps: {
        sources: [{ id: "s", company: "Acme", escapeDepth: 2, fetch: async () => jobs }],
        profile: profileOverride ?? fakeProfile(),
        inventory,
        store,
        client: { messages: { parse } } as any,
        screenFloor: 0,
        scoreFn: async () => ({ required: ["x"], matched: [], missing: ["Rust"], percent: 10 }),
      },
    });

    const calls: { method: string; payload: Record<string, unknown> }[] = [];
    bot.api.config.use((prev, method, payload, signal) => {
      calls.push({ method, payload: payload as Record<string, unknown> });
      if (method === "getMe") {
        return Promise.resolve({
          ok: true,
          result: { id: 1, is_bot: true, first_name: "t", username: "t_bot" },
        }) as any;
      }
      if (method === "sendMessage" || method === "editMessageText") {
        return Promise.resolve({
          ok: true,
          result: {
            message_id: calls.length,
            date: 0,
            chat: { id: (payload as any).chat_id, type: "private" },
            text: (payload as any).text ?? "",
          },
        }) as any;
      }
      return prev(method, payload, signal);
    });

    return { bot, calls, store, parse, logDir };
  }

  async function send(bot: ReturnType<typeof createBot>, text: string) {
    await bot.init();
    await bot.handleUpdate({
      update_id: Math.floor(Math.random() * 1e9),
      message: {
        message_id: 1,
        date: 0,
        chat: { id: 5, type: "private", first_name: "u" },
        from: { id: 5, is_bot: false, first_name: "u" },
        text,
        entities: text.startsWith("/")
          ? [{ type: "bot_command", offset: 0, length: (text.split(" ")[0] ?? text).length }]
          : undefined,
      },
    });
  }

  const replies = (calls: { method: string; payload: Record<string, unknown> }[]) =>
    calls.filter((c) => c.method === "sendMessage").map((c) => c.payload.text as string);

  it("/status reports both the sent count and the scored count", async () => {
    const { bot, calls, store } = harnessBot();
    store.markSent([{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" }] as any);
    store.markScored([{ id: "s:2", updatedAt: "2026-08-01T00:00:00Z" }] as any, "fp");
    await send(bot, "/status");
    expect(replies(calls)[0]).toContain("sent: 1");
    expect(replies(calls)[0]).toContain("scored: 1");
    store.close();
  });

  it("/status reports the lifetime usage figure, labelled as an estimate", async () => {
    const { bot, calls, store } = harnessBot();
    store.recordUsage({
      calls: 10,
      callsWithoutUsage: 0,
      inputTokens: 100_000,
      outputTokens: 5_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 1.25,
    });
    await send(bot, "/status");
    const reply = replies(calls)[0]!;
    expect(reply).toContain("💸 10 model calls · 100k in / 5k out · ~$1.25 (estimate)");
    store.close();
  });

  it("/status lists a title the role filter dropped, so an over-broad pattern is discoverable (D-20)", async () => {
    const profile = fakeProfile();
    profile.excludedRoles = ["account executive"];
    const { bot, calls, store } = harnessBot(profile, [
      rawJob("1", "Account Executive, Startups"),
      rawJob("2", "Backend Engineer"),
    ]);
    await send(bot, "/search");
    await send(bot, "/status");
    const reply = replies(calls).at(-1)!;
    expect(reply).toContain("Account Executive, Startups");
    store.close();
  });

  it("/gaps records its own model-call spend to the store, the same way /search does (owner's spend must be visible)", async () => {
    const { bot, store, parse } = harnessBot();
    parse.mockResolvedValue({
      parsed_output: { suggestions: [] },
      stop_reason: "stop",
      usage: { input_tokens: 500, output_tokens: 50 },
    });
    expect(store.lifetimeUsage().calls).toBe(0);
    await send(bot, "/search");
    // /search alone must not have recorded the /gaps model call.
    expect(store.lifetimeUsage().calls).toBe(0);
    await send(bot, "/gaps");
    const usage = store.lifetimeUsage();
    expect(usage.calls).toBe(1);
    expect(usage.inputTokens).toBe(500);
    expect(usage.outputTokens).toBe(50);
    store.close();
  });

  it("/reset clears both records and says so", async () => {
    const { bot, calls, store } = harnessBot();
    store.markSent([{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" }] as any);
    store.markScored([{ id: "s:2", updatedAt: "2026-08-01T00:00:00Z" }] as any, "fp");
    await send(bot, "/reset");
    expect(replies(calls)[0]).toContain("unscored");
    expect(store.count()).toBe(0);
    expect(store.scoredCount()).toBe(0);
    store.close();
  });

  it("uses the profile's configured language for /gaps suggestions (D-5)", async () => {
    const { bot, store, parse } = harnessBot(fakeProfile("ru"));
    await send(bot, "/search");
    await send(bot, "/gaps");
    const prompt = parse.mock.calls.at(-1)![0].messages[0].content as string;
    expect(prompt).toContain("Russian");
    store.close();
  });

  it("defaults to English wording when the profile says en", async () => {
    const { bot, store, parse } = harnessBot(fakeProfile("en"));
    await send(bot, "/search");
    await send(bot, "/gaps");
    const prompt = parse.mock.calls.at(-1)![0].messages[0].content as string;
    expect(prompt).toContain("English");
    store.close();
  });

  it("/last says so plainly before any run", async () => {
    const { bot, calls, store } = harnessBot();
    await send(bot, "/last");
    expect(replies(calls)[0]).toContain("No run recorded yet");
    store.close();
  });

  it("/search writes a real JSONL line to logDir and records the run in the database (Task 23)", async () => {
    const { bot, store, logDir } = harnessBot();
    await send(bot, "/search");

    expect(store.runCount()).toBe(1);
    const persisted = store.lastRun();
    expect(persisted).not.toBeNull();
    expect(persisted!.results).toHaveLength(1);
    expect(persisted!.results[0]!.percent).toBe(10);

    const path = join(logDir, `runs-${persisted!.startedAt.slice(0, 10)}.jsonl`);
    const parsed = JSON.parse(readFileSync(path, "utf8").trim());
    expect(parsed.results).toHaveLength(1);
    expect(parsed.results[0].coverage.missing).toEqual(["Rust"]);
    store.close();
  });

  it("/last reports the most recent run, best first, and points at the log file", async () => {
    const { bot, calls, store, logDir } = harnessBot(undefined, [rawJob("1"), rawJob("2")]);
    await send(bot, "/search");
    await send(bot, "/last");

    const reply = replies(calls).at(-1)!;
    expect(reply).toContain("10%");
    expect(reply).toContain("Full detail:");
    expect(reply).toContain(logDir);
    store.close();
  });
});
