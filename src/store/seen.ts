import { DatabaseSync } from "node:sqlite";
import type { Job } from "../pipeline/types.ts";

export interface SeenStore {
  filterNew(jobs: Job[]): Job[];
  markSent(jobs: Job[]): void;
  count(): number;
  /** Postings not yet scored against `fingerprint` (spec: scored records, distinct from sent). */
  filterUnscored(jobs: Job[], fingerprint: string): Job[];
  markScored(jobs: Job[], fingerprint: string): void;
  scoredCount(): number;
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
  `);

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
    reset() {
      clearSeen.run();
      clearScored.run();
    },
    close() {
      db.close();
    },
  };
}
