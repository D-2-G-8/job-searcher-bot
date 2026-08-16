export interface Progress {
  start(text: string): Promise<void>;
  update(text: string): Promise<void>;
  /**
   * Forces through the latest text that `update()` throttled, so the state a
   * caller last asked for always reaches Telegram even if it arrived inside
   * the throttle window. Call this once after the run that drives `update()`
   * finishes — otherwise the owner can be left watching a progress message
   * frozen mid-run with no way to tell it from a hang.
   */
  flush(): Promise<void>;
}

const DEFAULT_MIN_INTERVAL_MS = 1000;

export interface CreateProgressOptions {
  /** Minimum time between edits of the same message. Telegram rate-limits
   * rapid edits to one chat message; scoring 30 postings concurrently can
   * otherwise fire edits faster than that and the excess ones get rejected —
   * silently, since a failed edit must never abort the search. */
  minIntervalMs?: number;
  /** Injectable clock, for deterministic tests. */
  now?: () => number;
}

export function createProgress(
  send: (text: string) => Promise<number>,
  edit: (messageId: number, text: string) => Promise<void>,
  options: CreateProgressOptions = {},
): Progress {
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const now = options.now ?? Date.now;

  let messageId: number | null = null;
  let sentText = "";
  let lastEditAt = 0;
  // The most recent text update() was asked to show but held back because it
  // arrived inside the throttle window. Only the latest one is kept — an
  // intermediate value skipped by the throttle is fine to lose, the final one
  // is not, and flush() (or a later update() past the window) delivers it.
  let pendingText: string | null = null;

  async function applyEdit(text: string): Promise<void> {
    sentText = text;
    pendingText = null;
    lastEditAt = now();
    try {
      await edit(messageId!, text);
    } catch {
      // A failed progress edit — a rate limit, an unchanged-text rejection —
      // must never abort the search that is producing the results.
    }
  }

  return {
    async start(text) {
      messageId = await send(text);
      sentText = text;
      pendingText = null;
      lastEditAt = now();
    },
    async update(text) {
      if (messageId === null || text === sentText) return;
      if (now() - lastEditAt >= minIntervalMs) {
        await applyEdit(text);
      } else {
        pendingText = text;
      }
    },
    async flush() {
      if (messageId === null || pendingText === null) return;
      await applyEdit(pendingText);
    },
  };
}
