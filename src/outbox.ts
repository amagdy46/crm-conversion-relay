import { DatabaseSync } from "node:sqlite";

export type Destination = "google_ads" | "meta";

export type SendResult = { ok: true } | { ok: false; status: number; error: string };

export interface Delivery {
  key: string;
  destination: Destination;
  payload: unknown;
  attempts: number;
}

/**
 * The webhook handler only writes here; a worker sends. That keeps the CRM's
 * request fast, survives restarts, and makes "send once" a UNIQUE constraint
 * instead of something every code path has to remember.
 */
export class Outbox {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS deliveries (
        key             TEXT PRIMARY KEY,
        destination     TEXT NOT NULL,
        payload         TEXT NOT NULL,
        status          TEXT NOT NULL DEFAULT 'pending', -- pending | sent | failed | skipped
        attempts        INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL,
        last_error      TEXT,
        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries (status, next_attempt_at);
    `);
  }

  /** Returns false when this key was seen before (a stage re-entry or a CRM retry). */
  enqueue(key: string, destination: Destination, payload: unknown, now: Date): boolean {
    const t = now.getTime();
    const result = this.db
      .prepare(
        `INSERT INTO deliveries (key, destination, payload, next_attempt_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING`,
      )
      .run(key, destination, JSON.stringify(payload), t, t, t);
    return result.changes === 1;
  }

  /** Recorded so a skipped conversion is visible and is not retried later. */
  recordSkip(key: string, destination: Destination, reason: string, now: Date): boolean {
    const t = now.getTime();
    const result = this.db
      .prepare(
        `INSERT INTO deliveries (key, destination, payload, status, last_error, next_attempt_at, created_at, updated_at)
         VALUES (?, ?, 'null', 'skipped', ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING`,
      )
      .run(key, destination, reason, t, t, t);
    return result.changes === 1;
  }

  due(now: Date, limit: number): Delivery[] {
    const rows = this.db
      .prepare(
        `SELECT key, destination, payload, attempts FROM deliveries
         WHERE status = 'pending' AND next_attempt_at <= ?
         ORDER BY next_attempt_at LIMIT ?`,
      )
      .all(now.getTime(), limit) as {
      key: string;
      destination: Destination;
      payload: string;
      attempts: number;
    }[];
    return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
  }

  markSent(key: string, now: Date): void {
    this.db
      .prepare(
        `UPDATE deliveries SET status = 'sent', attempts = attempts + 1, last_error = NULL, updated_at = ? WHERE key = ?`,
      )
      .run(now.getTime(), key);
  }

  markRetry(key: string, error: string, nextAttemptAt: Date, now: Date): void {
    this.db
      .prepare(
        `UPDATE deliveries SET attempts = attempts + 1, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE key = ?`,
      )
      .run(error, nextAttemptAt.getTime(), now.getTime(), key);
  }

  markFailed(key: string, error: string, now: Date): void {
    this.db
      .prepare(
        `UPDATE deliveries SET status = 'failed', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE key = ?`,
      )
      .run(error, now.getTime(), key);
  }

  get(key: string): { status: string; attempts: number; lastError: string | null } | undefined {
    const row = this.db
      .prepare(`SELECT status, attempts, last_error AS lastError FROM deliveries WHERE key = ?`)
      .get(key) as { status: string; attempts: number; lastError: string | null } | undefined;
    return row && { ...row };
  }

  close(): void {
    this.db.close();
  }
}
