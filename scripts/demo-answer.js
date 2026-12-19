// Demo only: answers "keep" on every open item that has NO findings, so a
// recording can focus on the flagged ones. Real reviewers use the web page.
// The audit log names this script, not the reviewer, so nobody can mistake
// these for real decisions.
//
//   npm run demo:keep-unflagged
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { mailer } from '../src/mail.js';
import { decide } from '../src/campaign/decide.js';

const cfg = loadConfig();
const db = openDb(cfg.dbPath);
const send = mailer(cfg);
const c = db.prepare("SELECT id FROM campaigns WHERE status = 'open'").get();
if (!c) throw new Error('No open campaign.');
let n = 0;
// Privileged items need two answers (manager, then owner).
for (let round = 0; round < 3; round++) {
  for (const it of db.prepare("SELECT * FROM items WHERE campaign_id = ? AND status = 'open' AND risk = 'none'").all(c.id)) {
    await decide(db, cfg, send, {
      itemId: it.id, reviewer: it.reviewer, decision: 'keep',
      comment: 'Demo: kept by script (no findings).', actor: `demo-script (as ${it.reviewer})`,
    });
    n++;
  }
}
const left = db.prepare("SELECT username, entitlement, reviewer, risk FROM items WHERE campaign_id = ? AND status = 'open'").all(c.id);
console.log(`${n} answers recorded. Still open (flagged):`);
for (const i of left) console.log(`  ${i.risk.padEnd(8)} ${i.username} ${i.entitlement} -> ${i.reviewer}`);
db.close();
