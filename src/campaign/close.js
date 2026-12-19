// Closes a campaign: unanswered items follow policy (onNoResponse), and every
// revoke gets a remediation plan. Nothing changes in any IdP here: that is
// `npm run campaign:apply`, after you read the plan.
//
// Where a revoke goes depends on who owns the access:
//   - HR lists the role  -> "hr-change". Terraform builds the realm from
//     hr/employees.csv, so removing it in Keycloak would come back on the next
//     apply. The fix is a change to the HR feed (the bot writes the new CSV).
//   - nobody lists it    -> removed directly through the IdP's API (Terraform
//     doesn't manage it, so it stays gone).
//   - Entra ID           -> manual step: the bot is read only in the tenant.
import { audit } from '../audit.js';
import { tx } from '../db.js';
import { loadSnapshot } from '../collect.js';

export function planRemediation(item, snapshot) {
  const ev = JSON.parse(item.evidence);
  const person = ev.person ? snapshot.hr.find((p) => p.username === ev.person) : null;
  if (item.kind === 'account') {
    if (item.source === 'entra') return { action: 'manual', how: `Entra admin center > Users > ${item.username} > Edit properties > Account enabled: off` };
    return { action: 'disable', how: `Disable ${item.username} in ${item.source} and end its sessions` };
  }
  if (ev.role && person?.roles.includes(ev.role)) {
    return { action: 'hr-change', role: ev.role, person: person.username, how: `Remove ${ev.role} from ${person.username} in hr/employees.csv, merge, terraform apply` };
  }
  if (item.source === 'entra') {
    const [role, app] = item.entitlement.split('@');
    return { action: 'manual', how: `Entra admin center > Enterprise applications > ${app} > Users and groups > remove ${item.username} (${role})` };
  }
  if (item.kind === 'role' && item.source === 'keycloak') return { action: 'remove-role', role: ev.role, how: `Remove realm role ${ev.role} from ${item.username}` };
  return { action: 'remove-group', ref: ev.ref, how: `Remove ${item.username} from ${item.kind === 'role' ? `nw-role-${ev.role}` : item.entitlement} in ${item.source}` };
}

export function closeCampaign(db, cfg, { id, now = new Date(), actor = 'bot' } = {}) {
  const c = id
    ? db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id)
    : db.prepare("SELECT * FROM campaigns WHERE status = 'open' ORDER BY started_at DESC LIMIT 1").get();
  if (!c) throw new Error(id ? `No campaign ${id}.` : 'No open campaign.');
  if (c.status !== 'open') throw new Error(`Campaign ${c.id} is already ${c.status}.`);
  const snapshot = loadSnapshot(db, c.snapshot_id);
  const at = now.toISOString();
  return tx(db, () => {
    const policy = cfg.campaign.onNoResponse;
    const unanswered = db.prepare("SELECT * FROM items WHERE campaign_id = ? AND status = 'open'").all(c.id);
    for (const it of unanswered) {
      db.prepare("UPDATE items SET status = 'no-response', decided_by = ?, decided_at = ?, comment = ? WHERE id = ?")
        .run(`policy:${policy}`, at, `Not reviewed by ${it.reviewer} before the campaign closed.`, it.id);
    }
    const revoked = db.prepare(`SELECT * FROM items WHERE campaign_id = ? AND (status = 'revoked' OR (status = 'no-response' AND ? = 'revoke'))`)
      .all(c.id, policy);
    for (const it of revoked) {
      db.prepare('UPDATE items SET remediation = ? WHERE id = ?').run(JSON.stringify({ ...planRemediation(it, snapshot), result: 'planned' }), it.id);
    }
    db.prepare("UPDATE campaigns SET status = 'closed', closed_at = ? WHERE id = ?").run(at, c.id);
    audit(db, actor, 'campaign.closed', { campaign: c.id, unanswered: unanswered.length, onNoResponse: policy, revokes: revoked.length }, at);
    return { id: c.id, unanswered: unanswered.length, revokes: revoked.length };
  });
}

export function remediationPlan(db, id) {
  return db.prepare('SELECT * FROM items WHERE campaign_id = ? AND remediation IS NOT NULL ORDER BY source, username').all(id)
    .map((it) => ({ item: it, plan: JSON.parse(it.remediation) }));
}
