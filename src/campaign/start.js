// Starts a campaign: snapshot -> findings -> one review item per piece of
// non-birthright access (plus one per orphan or leaver account), each routed
// to a reviewer, who gets one email.
import { audit } from '../audit.js';
import { tx } from '../db.js';
import { collect, loadSnapshot } from '../collect.js';
import { runRules } from '../rules/index.js';
import { maxSeverity } from '../rules/context.js';
import { addressOf } from '../mail.js';
import { routeReviewer } from './routing.js';

const DAY = 86_400_000;

export function buildItems(snapshot, cfg, { now = new Date(), previous = null } = {}) {
  const { findings, ctx } = runRules(snapshot, cfg, { now, previous });
  const forAccount = (a) => findings.filter((f) => f.source === a.source && f.accountId === a.id);
  const items = [];
  const covered = new Set();

  for (const a of ctx.accounts) {
    const person = ctx.personOf(a);
    const af = forAccount(a);
    const accountLevel = af.filter((f) => f.rule === 'orphan-account' || f.rule === 'leaver-with-access');
    if (accountLevel.length) {
      // One decision about the whole account: keep it, or disable it.
      af.forEach((f) => covered.add(f));
      items.push({
        source: a.source, accountId: a.id, username: a.username, person: person?.username ?? null,
        kind: 'account', entitlement: 'account', role: null, privileged: true,
        findings: af, evidence: evidenceFor(a, ctx.entitlementsOf(a), person, null, ctx),
      });
      continue;
    }
    if (!a.enabled) continue;
    for (const e of ctx.entitlementsOf(a)) {
      if (ctx.isBirthright(e, person)) continue;
      const ef = af.filter((f) => f.entitlementKey === null || f.entitlementKey === e.key);
      ef.forEach((f) => covered.add(f));
      items.push({
        source: a.source, accountId: a.id, username: a.username, person: person?.username ?? null,
        kind: e.kind, entitlement: e.key.slice(e.kind.length + 1), role: e.role, privileged: ctx.isPrivileged(e),
        findings: ef, evidence: evidenceFor(a, [e], person, e, ctx),
      });
    }
  }
  // Findings with nothing to review (say, a dormant person with only birthright
  // access) go in the report as notes.
  const noted = findings.filter((f) => !covered.has(f));
  return { items, findings, noted, ctx };
}

function evidenceFor(a, ents, person, e, ctx) {
  return {
    displayName: a.displayName,
    enabled: a.enabled,
    lastLogin: a.lastLogin,
    lastLoginKnown: a.lastLoginKnown,
    lastLoginClient: a.lastLoginClient,
    createdAt: a.createdAt,
    hr: person ? { dept: ctx.deptName(person.dept), title: person.title, manager: person.manager, roles: person.roles, status: person.status } : null,
    grantedBy: e?.grantedBy ?? null,
    ref: e?.ref ?? null,
    entitlements: ents.map((x) => x.key),
  };
}

export async function startCampaign(db, cfg, send, { now = new Date(), name, snapshot } = {}) {
  const open = db.prepare("SELECT id FROM campaigns WHERE status = 'open'").get();
  if (open) throw new Error(`Campaign ${open.id} is still open. Close it first (npm run campaign:close).`);
  // Movers are measured against the snapshot of the last campaign ("since the last review").
  const lastCampaign = db.prepare('SELECT snapshot_id FROM campaigns ORDER BY started_at DESC LIMIT 1').get();
  const previous = lastCampaign ? loadSnapshot(db, lastCampaign.snapshot_id) : null;
  const snap = snapshot ?? (await collect(db, cfg, { now }));
  const { items, noted } = buildItems(snap, cfg, { now, previous });
  const hr = new Map(snap.hr.map((p) => [p.username, p]));

  const day = now.toISOString().slice(0, 10);
  const n = db.prepare('SELECT COUNT(*) AS n FROM campaigns WHERE id LIKE ?').get(`${day}%`).n;
  const id = `${day}-${String.fromCharCode(97 + n)}`;
  const dueAt = new Date(now.getTime() + cfg.campaign.durationDays * DAY).toISOString();

  tx(db, () => {
    db.prepare('INSERT INTO campaigns (id, name, snapshot_id, started_at, due_at, status) VALUES (?, ?, ?, ?, ?, ?)').run(
      id, name || `Access review ${day}`, snap.id, now.toISOString(), dueAt, 'open',
    );
    const insert = db.prepare(`INSERT INTO items (campaign_id, source, account_id, username, kind, entitlement, privileged,
      risk, findings, evidence, stage, reviewer, reviewer_why, due_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'open')`);
    for (const it of items) {
      const r = routeReviewer(hr, cfg, it, 1);
      insert.run(id, it.source, it.accountId, it.username, it.kind, it.entitlement, it.privileged ? 1 : 0,
        maxSeverity(it.findings.map((f) => f.severity)), JSON.stringify(it.findings),
        JSON.stringify({ ...it.evidence, person: it.person, role: it.role }), r.username, r.why, dueAt);
    }
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(`campaign.${id}.noted`, JSON.stringify(noted));
    audit(db, 'bot', 'campaign.started', { campaign: id, snapshot: snap.id, items: items.length, noted: noted.length, dueAt }, now.toISOString());
  });

  const byReviewer = db.prepare("SELECT reviewer, COUNT(*) AS n, SUM(risk IN ('high','critical')) AS hot FROM items WHERE campaign_id = ? GROUP BY reviewer").all(id);
  for (const r of byReviewer) {
    await send({
      to: addressOf(cfg, r.reviewer),
      subject: `Access review: ${r.n} item${r.n === 1 ? '' : 's'} for you to check by ${dueAt.slice(0, 10)}`,
      text: [
        `Hello ${r.reviewer},`,
        '',
        `Northwind's ${name || 'access review'} has ${r.n} item${r.n === 1 ? '' : 's'} for you${r.hot ? `, ${r.hot} of them flagged high risk` : ''}.`,
        'For each one, keep the access if the person still needs it for their job, or revoke it.',
        '',
        `Review here: ${cfg.publicUrl}/`,
        `Due: ${dueAt.slice(0, 10)}. Anything not reviewed by then is ${cfg.campaign.onNoResponse === 'revoke' ? 'revoked' : 'kept and reported'}.`,
      ].join('\n'),
    });
    audit(db, 'bot', 'mail.assigned', { campaign: id, reviewer: r.reviewer, items: r.n }, now.toISOString());
  }
  return { id, items: items.length, noted: noted.length, reviewers: byReviewer.length, dueAt };
}
