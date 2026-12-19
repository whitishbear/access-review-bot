// The evidence an auditor asks for: what was reviewed, by whom, what they
// decided and why, what changed afterwards and proof that it did. Written as
// Markdown (reads well on GitHub) plus a CSV of every decision.
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { getSetting } from './db.js';
import { loadSnapshot } from './collect.js';
import { verifyAudit } from './audit.js';

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const md = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function writeReport(db, cfg, id) {
  const c = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id);
  if (!c) throw new Error(`No campaign ${id}.`);
  const snap = loadSnapshot(db, c.snapshot_id);
  const items = db.prepare('SELECT * FROM items WHERE campaign_id = ? ORDER BY username, source, entitlement').all(id);
  const noted = JSON.parse(getSetting(db, `campaign.${id}.noted`) || '[]');
  const chain = verifyAudit(db);
  const count = (f) => items.filter(f).length;

  const lines = [
    `# ${c.name} (${c.id})`,
    '',
    `Status: **${c.status}**. Started ${c.started_at.slice(0, 16).replace('T', ' ')} UTC, due ${c.due_at.slice(0, 10)}${c.closed_at ? `, closed ${c.closed_at.slice(0, 10)}` : ''}${c.applied_at ? `, applied ${c.applied_at.slice(0, 10)}` : ''}.`,
    '',
    '## Summary',
    '',
    '| | |',
    '|---|---|',
    `| Sources | ${snap.sources.join(', ')}${snap.errors.length ? ` (failed: ${snap.errors.map((e) => e.source).join(', ')})` : ''} |`,
    `| People in HR | ${snap.hr.length} |`,
    `| Accounts in scope | ${snap.accounts.filter((a) => a.inScope).length} (out of scope: ${snap.accounts.filter((a) => !a.inScope).length}) |`,
    `| Items reviewed | ${items.length} (high or critical risk: ${count((i) => ['high', 'critical'].includes(i.risk))}) |`,
    `| Kept | ${count((i) => i.status === 'kept')} |`,
    `| Revoked | ${count((i) => i.status === 'revoked')} |`,
    `| No response | ${count((i) => i.status === 'no-response')} (policy: ${cfg.campaign.onNoResponse}) |`,
    `| Still open | ${count((i) => i.status === 'open')} |`,
    `| Sign-in evidence | Keycloak events since ${snap.evidence.keycloak?.since?.slice(0, 10) ?? 'not enabled'}; Okta lastLogin; Entra ID unknown (Free has no signInActivity) |`,
    '',
    '## Decisions',
    '',
    '| Person | Source | Access | Risk | Findings | Decision | By | Comment | Remediation |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  for (const it of items) {
    const f = JSON.parse(it.findings);
    const h = JSON.parse(it.history);
    const by = [...h.filter((x) => x.decision === 'keep' || x.decision === 'revoke').map((x) => `${x.reviewer} (stage ${x.stage}: ${x.decision}${x.actor ? `, recorded by ${x.actor}` : ''})`)];
    if (it.status === 'no-response') by.push(it.decided_by);
    if (it.status === 'open') by.push(`waiting on ${it.reviewer}`);
    const r = it.remediation ? JSON.parse(it.remediation) : null;
    const label = { planned: 'planned', done: 'done', 'hr-change': 'waiting for the HR change', manual: 'manual step', failed: 'FAILED' };
    const result = r?.result === 'hr-change' && r.verification?.gone ? 'HR change made' : label[r?.result ?? 'planned'] ?? r?.result;
    const rem = r ? `${r.action}: ${result}${r.error ? ` (${r.error})` : ''}${r.verification ? (r.verification.gone ? ', verified gone' : ', still present') : ''}` : '';
    lines.push(`| ${md(it.username)} | ${it.source} | ${md(it.entitlement)}${it.privileged ? ' (privileged)' : ''} | ${it.risk} | ${md(f.map((x) => `${x.rule}: ${x.message}`).join(' / '))} | ${it.status} | ${md(by.join(', '))} | ${md(h.map((x) => x.comment).filter(Boolean).join(' / '))} | ${md(rem)} |`);
  }

  const hrItems = items.filter((i) => i.remediation && JSON.parse(i.remediation).action === 'hr-change');
  if (hrItems.length) {
    lines.push('', '## HR changes to make', '',
      'These roles are listed in hr/employees.csv, so Terraform would put them back if the bot removed them in Keycloak.',
      'Open a pull request in iam-lab with the proposed file, merge it, run terraform apply from main, then `npm run report` to re-check.', '');
    for (const i of hrItems) lines.push(`- ${JSON.parse(i.remediation).how}`);
    if (existsSync(join(cfg.reportsDir, id, 'employees.proposed.csv'))) lines.push('', 'Proposed file: [employees.proposed.csv](employees.proposed.csv)');
  }
  const manual = items.filter((i) => i.remediation && JSON.parse(i.remediation).action === 'manual');
  if (manual.length) {
    lines.push('', '## Manual steps', '');
    for (const i of manual) lines.push(`- ${JSON.parse(i.remediation).how}`);
  }
  if (noted.length) {
    lines.push('', '## Noted, nothing to review', '', 'Findings on people whose only access is birthright access.', '');
    for (const f of noted) lines.push(`- **${f.severity}** ${f.rule}: ${f.message}`);
  }
  lines.push('', '## Audit log', '',
    chain.ok
      ? `Hash chain intact: ${chain.entries} entries, last hash \`${chain.lastHash}\`. Committing this report anchors the log: any later edit to an earlier entry changes every hash after it.`
      : `**Hash chain BROKEN at entry ${chain.brokenAt}: ${chain.reason}.**`,
    '');

  const dir = join(cfg.reportsDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'report.md'), lines.join('\n'));
  const header = ['item', 'source', 'username', 'access', 'privileged', 'risk', 'findings', 'status', 'decided_by', 'decided_at', 'history', 'remediation'];
  const rows = items.map((it) => [it.id, it.source, it.username, it.entitlement, it.privileged, it.risk,
    JSON.parse(it.findings).map((f) => f.rule).join(';'), it.status, it.decided_by, it.decided_at, it.history, it.remediation ?? ''].map(csvCell).join(','));
  writeFileSync(join(dir, 'decisions.csv'), [header.join(','), ...rows].join('\n') + '\n');
  return { dir, items: items.length, chain };
}
