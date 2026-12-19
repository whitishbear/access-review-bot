// Carries out a closed campaign's revokes, then checks they worked by taking
// a fresh snapshot (closed loop). HR changes become a proposed employees.csv
// in the report folder, for a pull request to iam-lab.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit } from '../audit.js';
import { collect, connectors } from '../collect.js';
import { withRoleRemoved } from '../hr.js';
import { remediationPlan } from './close.js';

export async function applyCampaign(db, cfg, { id, now = new Date(), sources = connectors(cfg), actor = 'bot' }) {
  const c = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id);
  if (!c) throw new Error(`No campaign ${id}.`);
  if (c.status !== 'closed') throw new Error(`Campaign ${id} is ${c.status}: only a closed campaign can be applied.`);
  const bySource = new Map(sources.map((s) => [s.source, s]));
  const results = [];

  let hrText = readFileSync(cfg.hrCsv, 'utf8');
  const hrChanges = [];

  for (const { item, plan } of remediationPlan(db, id)) {
    const conn = bySource.get(item.source);
    let result = 'done';
    let error = null;
    try {
      switch (plan.action) {
        case 'disable':
          if (!conn?.disable) throw new Error(`${item.source} can't disable accounts`);
          await conn.disable(item.account_id);
          break;
        case 'remove-role':
          await conn.removeRole(item.account_id, plan.role);
          break;
        case 'remove-group':
          if (!conn?.removeGroup) throw new Error(`${item.source} can't remove group members`);
          await conn.removeGroup(item.account_id, plan.ref);
          break;
        case 'hr-change': {
          const r = withRoleRemoved(hrText, plan.person, plan.role);
          hrText = r.text;
          if (r.changed) hrChanges.push(`${plan.person}: remove ${plan.role}`);
          result = 'hr-change';
          break;
        }
        default:
          result = 'manual';
      }
    } catch (err) {
      result = 'failed';
      error = err.message;
    }
    const remediation = { ...plan, result, error, appliedAt: now.toISOString() };
    db.prepare('UPDATE items SET remediation = ? WHERE id = ?').run(JSON.stringify(remediation), item.id);
    audit(db, actor, 'remediation.applied', { item: item.id, action: plan.action, result, error }, now.toISOString());
    results.push({ item, remediation });
  }

  if (hrChanges.length) {
    const dir = join(cfg.reportsDir, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'employees.proposed.csv'), hrText);
  }
  db.prepare("UPDATE campaigns SET status = 'applied', applied_at = ? WHERE id = ?").run(now.toISOString(), id);
  audit(db, actor, 'campaign.applied', { campaign: id, actions: results.length, hrChanges }, now.toISOString());

  const verification = await verifyCampaign(db, cfg, { id, now, sources, actor });
  return { results, hrChanges, verification };
}

/** Fresh snapshot, then: is each revoked thing really gone? */
export async function verifyCampaign(db, cfg, { id, now = new Date(), sources = connectors(cfg), actor = 'bot' }) {
  const snap = await collect(db, cfg, { now, sources, actor });
  const out = { snapshot: snap.id, verified: 0, notYet: 0 };
  for (const { item, plan } of remediationPlan(db, id)) {
    const acct = snap.accounts.find((a) => a.source === item.source && a.id === item.account_id);
    let gone;
    if (item.kind === 'account') gone = !acct || !acct.enabled;
    else gone = !snap.entitlements.some((e) => e.source === item.source && e.accountId === item.account_id
      && e.key === `${item.kind}:${item.entitlement}`);
    const verification = { gone, checkedAt: now.toISOString(), snapshot: snap.id };
    db.prepare('UPDATE items SET remediation = ? WHERE id = ?').run(JSON.stringify({ ...plan, verification }), item.id);
    gone ? out.verified++ : out.notYet++;
  }
  audit(db, actor, 'campaign.verified', { campaign: id, ...out }, now.toISOString());
  return out;
}
