// One SQLite file (node:sqlite, built into Node 22.13+) holds the snapshots,
// campaigns, review items and the audit log.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS snapshots (
      id        INTEGER PRIMARY KEY,
      taken_at  TEXT NOT NULL,
      data      TEXT NOT NULL            -- JSON: hr, accounts, entitlements, evidence window
    );

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS campaigns (
      id           TEXT PRIMARY KEY,     -- e.g. 2026-12-17-a
      name         TEXT NOT NULL,
      snapshot_id  INTEGER NOT NULL REFERENCES snapshots(id),
      started_at   TEXT NOT NULL,
      due_at       TEXT NOT NULL,
      closed_at    TEXT,
      applied_at   TEXT,
      status       TEXT NOT NULL          -- open | closed | applied
    );

    CREATE TABLE IF NOT EXISTS items (
      id              INTEGER PRIMARY KEY,
      campaign_id     TEXT NOT NULL REFERENCES campaigns(id),
      source          TEXT NOT NULL,      -- keycloak | okta | entra
      account_id      TEXT NOT NULL,
      username        TEXT NOT NULL,
      kind            TEXT NOT NULL,      -- role | group | account
      entitlement     TEXT NOT NULL,      -- it-admin, EPD, or "account"
      privileged      INTEGER NOT NULL,
      risk            TEXT NOT NULL,      -- none | low | medium | high | critical
      findings        TEXT NOT NULL,      -- JSON array
      evidence        TEXT NOT NULL,      -- JSON object
      stage           INTEGER NOT NULL,   -- 1 = manager, 2 = owner
      reviewer        TEXT NOT NULL,
      reviewer_why    TEXT NOT NULL,
      due_at          TEXT NOT NULL,
      escalated       INTEGER NOT NULL DEFAULT 0,
      last_reminded   TEXT,
      status          TEXT NOT NULL,      -- open | kept | revoked | no-response
      decided_by      TEXT,
      decided_at      TEXT,
      comment         TEXT,
      history         TEXT NOT NULL DEFAULT '[]', -- JSON: earlier stages, escalations
      remediation     TEXT                -- JSON, set when the campaign closes
    );
    CREATE INDEX IF NOT EXISTS items_reviewer ON items (reviewer, status);

    CREATE TABLE IF NOT EXISTS audit (
      seq        INTEGER PRIMARY KEY,
      at         TEXT NOT NULL,
      actor      TEXT NOT NULL,
      action     TEXT NOT NULL,
      data       TEXT NOT NULL,
      prev_hash  TEXT NOT NULL,
      hash       TEXT NOT NULL
    );
  `);
  return db;
}

export const getSetting = (db, key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
export const setSetting = (db, key, value) =>
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
