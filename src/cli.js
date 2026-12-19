// npm run collect | findings | campaign:start | campaign:status | campaign:remind
//         | campaign:close | campaign:apply | report | verify-log
// Options: --now 2027-01-10T09:00:00Z (rehearse a later date), --name "Q1 review", --yes
import { createInterface } from 'node:readline/promises';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { collect, loadSnapshot } from './collect.js';
import { runRules } from './rules/index.js';
import { mailer } from './mail.js';
import { startCampaign } from './campaign/start.js';
import { remind } from './campaign/remind.js';
import { closeCampaign, remediationPlan } from './campaign/close.js';
import { applyCampaign, verifyCampaign } from './campaign/apply.js';
import { writeReport } from './report.js';
import { verifyAudit } from './audit.js';

const [cmd, ...rest] = process.argv.slice(2);
const flags = {};
const args = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--yes') flags.yes = true;
  else if (rest[i].startsWith('--')) flags[rest[i].slice(2)] = rest[++i];
  else args.push(rest[i]);
}
const now = flags.now ? new Date(flags.now) : new Date();
if (Number.isNaN(now.getTime())) throw new Error('--now must be a date like 2027-01-10T09:00:00Z');

const cfg = loadConfig();
const db = openDb(cfg.dbPath);
const send = mailer(cfg);
const latestCampaign = () => db.prepare('SELECT id FROM campaigns ORDER BY started_at DESC LIMIT 1').get()?.id;

function printFindings(findings) {
  const order = ['critical', 'high', 'medium', 'low'];
  findings.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
  for (const f of findings) console.log(`  ${f.severity.padEnd(8)} ${f.rule.padEnd(19)} ${f.source.padEnd(8)} ${f.username.padEnd(14)} ${f.message}`);
}

switch (cmd) {
  case 'collect':
  case 'findings': {
    const lastCampaign = db.prepare('SELECT snapshot_id FROM campaigns ORDER BY started_at DESC LIMIT 1').get();
    const previous = lastCampaign ? loadSnapshot(db, lastCampaign.snapshot_id) : null;
    const snap = await collect(db, cfg, { now, actor: 'cli' });
    console.log(`Snapshot ${snap.id}: ${snap.sources.join(', ')}. ${snap.accounts.length} accounts (${snap.accounts.filter((a) => a.inScope).length} in scope), ${snap.entitlements.length} entitlements, ${snap.hr.length} people in HR.`);
    for (const e of snap.errors) console.log(`  ${e.source} FAILED: ${e.error}`);
    const ev = snap.evidence.keycloak;
    if (ev) console.log(`Keycloak evidence: sign-in events ${ev.signInEvents ? `on (seen since ${ev.since.slice(0, 10)})` : 'OFF'}, admin events ${ev.adminEvents ? 'on' : 'OFF'}.`);
    const { findings } = runRules(snap, cfg, { now, previous });
    console.log(`${findings.length} finding${findings.length === 1 ? '' : 's'}.`);
    if (cmd === 'findings') printFindings(findings);
    break;
  }
  case 'start': {
    const r = await startCampaign(db, cfg, send, { now, name: flags.name });
    console.log(`Started campaign ${r.id}: ${r.items} items for ${r.reviewers} reviewers, due ${r.dueAt.slice(0, 10)}. ${r.noted} findings noted without a review item.`);
    console.log(cfg.mail.mode === 'smtp' ? 'Emails sent.' : `Emails written to ${cfg.mail.outboxDir}/ (MAIL_MODE=outbox).`);
    break;
  }
  case 'status': {
    const id = args[0] || latestCampaign();
    if (!id) { console.log('No campaigns yet.'); break; }
    const c = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id);
    console.log(`${c.id} "${c.name}": ${c.status}, due ${c.due_at.slice(0, 10)}`);
    for (const r of db.prepare('SELECT reviewer, status, COUNT(*) AS n FROM items WHERE campaign_id = ? GROUP BY reviewer, status ORDER BY reviewer').all(id)) {
      console.log(`  ${r.reviewer.padEnd(14)} ${r.status.padEnd(12)} ${r.n}`);
    }
    break;
  }
  case 'remind': {
    const r = await remind(db, cfg, send, { now });
    console.log(`Reminded ${r.reminded.length} reviewer(s), escalated ${r.escalated.length} item(s).`);
    for (const e of r.escalated) console.log(`  item ${e.item}: ${e.from} -> ${e.to}`);
    break;
  }
  case 'close': {
    const r = closeCampaign(db, cfg, { id: args[0], now, actor: 'cli' });
    console.log(`Closed ${r.id}. ${r.unanswered} unanswered item(s) handled as "${cfg.campaign.onNoResponse}". ${r.revokes} revoke(s) planned.`);
    console.log('Read the plan with: npm run campaign:apply');
    break;
  }
  case 'apply': {
    const id = args[0] || latestCampaign();
    const plan = remediationPlan(db, id);
    console.log(`Remediation plan for ${id}:`);
    for (const { item, plan: p } of plan) console.log(`  ${p.action.padEnd(12)} ${item.source.padEnd(8)} ${p.how}`);
    if (plan.length === 0) console.log('  (nothing to change)');
    if (!flags.yes) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question('Carry out this plan? Only "yes" is accepted: ');
      rl.close();
      if (answer.trim() !== 'yes') { console.log('Nothing changed.'); break; }
    }
    const r = await applyCampaign(db, cfg, { id, now, actor: 'cli' });
    for (const { item, remediation } of r.results) console.log(`  ${remediation.result.padEnd(9)} ${item.username} ${item.entitlement}${remediation.error ? `: ${remediation.error}` : ''}`);
    console.log(`Verified with a fresh snapshot: ${r.verification.verified} gone, ${r.verification.notYet} still there (HR changes and manual steps stay until done).`);
    const rep = writeReport(db, cfg, id);
    console.log(`Report: ${rep.dir}/report.md`);
    break;
  }
  case 'report': {
    const id = args[0] || latestCampaign();
    const c = db.prepare('SELECT status FROM campaigns WHERE id = ?').get(id);
    if (c?.status === 'applied') {
      const v = await verifyCampaign(db, cfg, { id, now, actor: 'cli' });
      console.log(`Re-checked: ${v.verified} gone, ${v.notYet} still there.`);
    }
    const rep = writeReport(db, cfg, id);
    console.log(`Report: ${rep.dir}/report.md (${rep.items} items). Audit chain ${rep.chain.ok ? 'intact' : 'BROKEN'}.`);
    break;
  }
  case 'verify-log': {
    const r = verifyAudit(db);
    console.log(r.ok ? `Audit log intact: ${r.entries} entries, last hash ${r.lastHash}` : `Audit log BROKEN at entry ${r.brokenAt}: ${r.reason}`);
    process.exitCode = r.ok ? 0 : 1;
    break;
  }
  default:
    console.log('Commands: collect, findings, start, status, remind, close, apply, report, verify-log');
    process.exitCode = 1;
}
db.close();
