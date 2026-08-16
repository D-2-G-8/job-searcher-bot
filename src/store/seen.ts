import { DatabaseSync } from "node:sqlite";
import type { Gap } from "../pipeline/gaps.ts";
import type { Job } from "../pipeline/types.ts";
import type { UsageTotals } from "../usage/meter.ts";

export interface SeenStore {
  filterNew(jobs: Job[]): Job[];
  markSent(jobs: Job[]): void;
  count(): number;
  /** Postings not yet scored against `fingerprint` (spec: scored records, distinct from sent). */
  filterUnscored(jobs: Job[], fingerprint: string): Job[];
  markScored(jobs: Job[], fingerprint: string): void;
  scoredCount(): number;
  /** One row per run. Called by the bot after a run returns — never by runSearch itself. */
  recordUsage(t: UsageTotals): void;
  /** Sum of every recorded run's usage. `callsWithoutUsage` is always 0 here:
   * the lifetime table does not carry that per-run diagnostic across runs,
   * only the token/cost figures it was designed to total. */
  lifetimeUsage(): UsageTotals;
  /**
   * The last run's gap report. Held in the database rather than in memory
   * because the owner restarts the bot routinely during development, and a
   * restart used to silently discard the gaps — /gaps then answered "no run
   * yet" for a run that had cost real money minutes earlier.
   */
  saveGaps(gaps: Gap[]): void;
  loadGaps(): Gap[] | null;
  reset(): void;
  close(): void;
}

export function openSeenStore(path: string): SeenStore {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS seen (
      job_id     TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      sent_at    TEXT NOT NULL,
      PRIMARY KEY (job_id, updated_at)
    );

    CREATE TABLE IF NOT EXISTS scored (
      job_id      TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      scored_at   TEXT NOT NULL,
      PRIMARY KEY (job_id, updated_at, fingerprint)
    );

    CREATE TABLE IF NOT EXISTS usage (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      recorded_at  TEXT NOT NULL,
      calls        INTEGER NOT NULL,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      cache_read_tokens INTEGER NOT NULL,
      cache_write_tokens INTEGER NOT NULL,
      cost_usd     REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gaps (
      id       INTEGER PRIMARY KEY CHECK (id = 1),
      payload  TEXT NOT NULL,
      saved_at TEXT NOT NULL
    );
  `);

  const putGaps = db.prepare(
    "INSERT INTO gaps (id, payload, saved_at) VALUES (1, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, saved_at = excluded.saved_at",
  );
  const getGaps = db.prepare("SELECT payload FROM gaps WHERE id = 1");

  const has = db.prepare("SELECT 1 FROM seen WHERE job_id = ? AND updated_at = ?");
  const insert = db.prepare(
    "INSERT OR IGNORE INTO seen (job_id, updated_at, sent_at) VALUES (?, ?, ?)",
  );
  const countAll = db.prepare("SELECT COUNT(*) AS n FROM seen");
  const clearSeen = db.prepare("DELETE FROM seen");

  const hasScored = db.prepare(
    "SELECT 1 FROM scored WHERE job_id = ? AND updated_at = ? AND fingerprint = ?",
  );
  const insertScored = db.prepare(
    "INSERT OR IGNORE INTO scored (job_id, updated_at, fingerprint, scored_at) VALUES (?, ?, ?, ?)",
  );
  const countScored = db.prepare("SELECT COUNT(*) AS n FROM scored");
  const clearScored = db.prepare("DELETE FROM scored");

  const insertUsage = db.prepare(
    "INSERT INTO usage (recorded_at, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const sumUsage = db.prepare(`
    SELECT
      COALESCE(SUM(calls), 0) AS calls,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
      COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
      COALESCE(SUM(cost_usd), 0) AS cost_usd
    FROM usage
  `);

  return {
    filterNew(jobs) {
      return jobs.filter((j) => has.get(j.id, j.updatedAt) === undefined);
    },
    markSent(jobs) {
      const now = new Date().toISOString();
      for (const j of jobs) insert.run(j.id, j.updatedAt, now);
    },
    count() {
      return Number((countAll.get() as { n: number }).n);
    },
    filterUnscored(jobs, fingerprint) {
      return jobs.filter((j) => hasScored.get(j.id, j.updatedAt, fingerprint) === undefined);
    },
    markScored(jobs, fingerprint) {
      const now = new Date().toISOString();
      for (const j of jobs) insertScored.run(j.id, j.updatedAt, fingerprint, now);
    },
    scoredCount() {
      return Number((countScored.get() as { n: number }).n);
    },
    recordUsage(t) {
      insertUsage.run(
        new Date().toISOString(),
        t.calls,
        t.inputTokens,
        t.outputTokens,
        t.cacheReadTokens,
        t.cacheWriteTokens,
        t.costUsd,
      );
    },
    lifetimeUsage() {
      const row = sumUsage.get() as {
        calls: number;
        input_tokens: number;
        output_tokens: number;
        cache_read_tokens: number;
        cache_write_tokens: number;
        cost_usd: number;
      };
      return {
        calls: Number(row.calls),
        // Not persisted per-run — see the interface doc on lifetimeUsage.
        callsWithoutUsage: 0,
        inputTokens: Number(row.input_tokens),
        outputTokens: Number(row.output_tokens),
        cacheReadTokens: Number(row.cache_read_tokens),
        cacheWriteTokens: Number(row.cache_write_tokens),
        costUsd: Number(row.cost_usd),
      };
    },
    saveGaps(gaps) {
      putGaps.run(JSON.stringify(gaps), new Date().toISOString());
    },
    loadGaps() {
      const row = getGaps.get() as { payload: string } | undefined;
      if (row === undefined) return null;
      // A row written by an older or corrupted build must read as "no run yet"
      // rather than crash the /gaps command.
      try {
        const parsed: unknown = JSON.parse(row.payload);
        return Array.isArray(parsed) ? (parsed as Gap[]) : null;
      } catch {
        return null;
      }
    },
    reset() {
      // /reset means "forget what you have sent so these postings come round
      // again" — it does not mean "erase the spend record", nor the gap
      // report, which is advice about her resume rather than a record of what
      // was sent. The usage and gaps tables are deliberately left untouched.
      clearSeen.run();
      clearScored.run();
    },
    close() {
      db.close();
    },
  };
}
