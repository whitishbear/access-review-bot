// Append-only audit log with a hash chain: each entry's hash covers the entry
// and the previous hash, so changing or deleting an old entry breaks every
// hash after it. `npm run verify-log` checks the chain. The last hash goes
// into each campaign report: commit the report to git and the chain is
// anchored outside this database.
import { createHash } from 'node:crypto';

const GENESIS = '0'.repeat(64);

const hashOf = (e) =>
  createHash('sha256').update(JSON.stringify([e.seq, e.at, e.actor, e.action, e.data, e.prev_hash])).digest('hex');

export function audit(db, actor, action, data = {}, at = new Date().toISOString()) {
  const last = db.prepare('SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1').get();
  const entry = {
    seq: (last?.seq ?? 0) + 1,
    at,
    actor,
    action,
    data: JSON.stringify(data),
    prev_hash: last?.hash ?? GENESIS,
  };
  entry.hash = hashOf(entry);
  db.prepare('INSERT INTO audit (seq, at, actor, action, data, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    entry.seq, entry.at, entry.actor, entry.action, entry.data, entry.prev_hash, entry.hash,
  );
  return entry;
}

/** { ok, entries, lastHash } or { ok: false, brokenAt, reason }. */
export function verifyAudit(db) {
  let prev = GENESIS;
  let expectedSeq = 1;
  const rows = db.prepare('SELECT * FROM audit ORDER BY seq').all();
  for (const row of rows) {
    if (row.seq !== expectedSeq) return { ok: false, brokenAt: expectedSeq, reason: `entry ${expectedSeq} is missing` };
    if (row.prev_hash !== prev) return { ok: false, brokenAt: row.seq, reason: 'previous hash does not match' };
    if (hashOf(row) !== row.hash) return { ok: false, brokenAt: row.seq, reason: 'entry was changed after it was written' };
    prev = row.hash;
    expectedSeq++;
  }
  return { ok: true, entries: rows.length, lastHash: prev };
}

export const lastAuditHash = (db) => db.prepare('SELECT hash FROM audit ORDER BY seq DESC LIMIT 1').get()?.hash ?? GENESIS;
