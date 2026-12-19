// A reviewer's keep or revoke. The server checks it is their item, still open,
// and that a comment is there when policy asks for one.
import { audit } from '../audit.js';
import { tx } from '../db.js';
import { loadSnapshot } from '../collect.js';
import { addressOf } from '../mail.js';
import { routeReviewer } from './routing.js';

export class DecisionError extends Error {}

export function needsComment(cfg, item, decision) {
  const rules = cfg.campaign.commentRequiredFor;
  if (decision === 'revoke') return rules.includes('revoke');
  return rules.includes('keep-high-risk') && (item.risk === 'high' || item.risk === 'critical');
}

// `actor` is who the audit log names; it differs from the reviewer only for
// scripts/demo-answer.js, which says so.
export async function decide(db, cfg, send, { itemId, reviewer, decision, comment = '', now = new Date(), actor = reviewer }) {
  if (!['keep', 'revoke'].includes(decision)) throw new DecisionError('Choose keep or revoke.');
  comment = String(comment).trim().slice(0, 1000);
  const notify = [];
  const result = tx(db, () => {
    const item = db.prepare(`SELECT i.*, c.status AS campaign_status, c.snapshot_id FROM items i
      JOIN campaigns c ON c.id = i.campaign_id WHERE i.id = ?`).get(itemId);
    if (!item || item.reviewer !== reviewer) throw new DecisionError('That item is not yours to review.');
    if (item.campaign_status !== 'open' || item.status !== 'open') throw new DecisionError('That item is already decided or the campaign is closed.');
    if (needsComment(cfg, item, decision) && comment.length < 5) {
      throw new DecisionError(decision === 'revoke' ? 'Say why you revoke it (a few words).' : 'This item is high risk: say why the person still needs it.');
    }
    const at = now.toISOString();
    const history = JSON.parse(item.history);
    history.push({ stage: item.stage, reviewer, decision, comment, at, ...(actor !== reviewer ? { actor } : {}) });
    const evidence = JSON.parse(item.evidence);

    // A "keep" on privileged access goes to the role owner for a second look.
    if (decision === 'keep' && item.stage === 1 && item.privileged && item.kind === 'role') {
      const snap = loadSnapshot(db, item.snapshot_id);
      const hr = new Map(snap.hr.map((p) => [p.username, p]));
      let next = null;
      try {
        next = routeReviewer(hr, cfg, { username: item.username, person: evidence.person, role: evidence.role, kind: item.kind }, 2, [reviewer]);
      } catch {
        // Nobody independent is left (owner = the person, and every fallback
        // already took part). Keep the manager's decision and say so loudly.
      }
      if (!next) {
        history.push({ stage: 2, reviewer: 'bot', decision: 'second check skipped', comment: 'No independent owner or fallback reviewer: add one in policy/campaign.json.', at });
        db.prepare("UPDATE items SET status = 'kept', decided_by = ?, decided_at = ?, comment = ?, history = ? WHERE id = ?")
          .run(reviewer, at, comment, JSON.stringify(history), item.id);
        audit(db, actor, 'item.decided', { item: item.id, stage: 1, decision, comment, secondCheck: 'skipped' }, at);
        return { status: 'kept' };
      }
      db.prepare('UPDATE items SET stage = 2, reviewer = ?, reviewer_why = ?, escalated = 0, last_reminded = NULL, history = ? WHERE id = ?')
        .run(next.username, next.why, JSON.stringify(history), item.id);
      audit(db, actor, 'item.decided', { item: item.id, stage: 1, decision, comment, next: next.username }, at);
      notify.push({ to: next.username, item });
      return { status: 'stage-2', nextReviewer: next.username };
    }
    const status = decision === 'keep' ? 'kept' : 'revoked';
    db.prepare('UPDATE items SET status = ?, decided_by = ?, decided_at = ?, comment = ?, history = ? WHERE id = ?')
      .run(status, reviewer, at, comment, JSON.stringify(history), item.id);
    audit(db, actor, 'item.decided', { item: item.id, stage: item.stage, decision, comment }, at);
    return { status };
  });
  for (const n of notify) {
    await send({
      to: addressOf(cfg, n.to),
      subject: `Access review: second check of ${n.item.username}'s ${n.item.entitlement}`,
      text: `Hello ${n.to},\n\n${n.item.username}'s manager kept ${n.item.entitlement}. As its owner, please confirm or revoke it.\n\nReview here: ${cfg.publicUrl}/\n`,
    });
  }
  return result;
}
