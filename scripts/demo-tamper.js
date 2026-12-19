// Demo only: plays a dishonest admin who edits one old decision to hide a
// revoke, and shows the hash chain catches it. Works on a copy
// (data/tampered.db), so the real database is never touched.
//
//   npm run demo:tamper
import { rmSync } from 'node:fs';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { verifyAudit } from '../src/audit.js';

const cfg = loadConfig();
const copyPath = cfg.dbPath.replace(/[^/\\]+$/, 'tampered.db');
rmSync(copyPath, { force: true });
const real = openDb(cfg.dbPath);
real.exec(`VACUUM INTO '${copyPath.replace(/'/g, "''")}'`);
const before = verifyAudit(real);
real.close();

const db = openDb(copyPath);
const row = db.prepare("SELECT seq, actor, data FROM audit WHERE action = 'item.decided' AND data LIKE '%\"revoke\"%' ORDER BY seq LIMIT 1").get();
if (!row) throw new Error('No revoke in the audit log yet: run a campaign first.');
db.prepare('UPDATE audit SET data = ? WHERE seq = ?').run(row.data.replace('"revoke"', '"keep"'), row.seq);
const after = verifyAudit(db);
db.close();

console.log(`Real log:     ${before.ok ? `intact, ${before.entries} entries` : `BROKEN at ${before.brokenAt}`}`);
console.log(`Copy, after changing entry ${row.seq} (${row.actor}'s revoke -> keep):`);
console.log(`              ${after.ok ? 'intact (this should not happen)' : `BROKEN at entry ${after.brokenAt}: ${after.reason}`}`);
