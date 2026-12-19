// Reminders and escalation, run every hour by `npm start` (or by hand with
// `npm run campaign:remind`, which takes --now to rehearse a later date).
//   - every reminderEveryDays: one email per reviewer with open items
//   - after escalateAfterDays: open items move to the reviewer's manager
import { audit } from '../audit.js';
import { tx } from '../db.js';
import { loadSnapshot } from '../collect.js';
import { addressOf } from '../mail.js';
import { escalationTarget } from './routing.js';

const DAY = 86_400_000;

export async function remind(db, cfg, send, { now = new Date() } = {}) {
  const at = now.toISOString();
  const out = { reminded: [], escalated: [] };
  for (const c of db.prepare("SELECT * FROM campaigns WHERE status = 'open'").all()) {
    const age = (now - new Date(c.started_at)) / DAY;
    if (age >= cfg.campaign.escalateAfterDays) {
      const hr = new Map(loadSnapshot(db, c.snapshot_id).hr.map((p) => [p.username, p]));
      const moves = [];
      tx(db, () => {
        for (const it of db.prepare("SELECT * FROM items WHERE campaign_id = ? AND status = 'open' AND escalated = 0").all(c.id)) {
          const evidence = JSON.parse(it.evidence);
          const history = JSON.parse(it.history);
          const earlier = history.map((h) => h.reviewer);
          const to = escalationTarget(hr, cfg, { reviewer: it.reviewer, person: evidence.person }, [it.reviewer, ...earlier]);
          if (!to) continue;
          history.push({ stage: it.stage, reviewer: it.reviewer, decision: 'no answer, escalated', at });
          db.prepare('UPDATE items SET reviewer = ?, reviewer_why = ?, escalated = 1, last_reminded = NULL, history = ? WHERE id = ?')
            .run(to.username, to.why, JSON.stringify(history), it.id);
          audit(db, 'bot', 'item.escalated', { item: it.id, from: it.reviewer, to: to.username }, at);
          moves.push({ from: it.reviewer, to: to.username, item: it });
        }
      });
      for (const m of moves) {
        out.escalated.push({ item: m.item.id, from: m.from, to: m.to });
        await send({
          to: addressOf(cfg, m.to),
          subject: `Access review escalated to you: ${m.item.username}'s ${m.item.entitlement}`,
          text: `Hello ${m.to},\n\n${m.from} has not reviewed ${m.item.username}'s ${m.item.entitlement} after ${cfg.campaign.escalateAfterDays} days, so it comes to you.\nDue ${c.due_at.slice(0, 10)}.\n\nReview here: ${cfg.publicUrl}/\n`,
        });
      }
    }
    const reviewers = db.prepare(`SELECT reviewer, COUNT(*) AS n, MAX(COALESCE(last_reminded, ?)) AS last FROM items
      WHERE campaign_id = ? AND status = 'open' GROUP BY reviewer`).all(c.started_at, c.id);
    for (const r of reviewers) {
      if ((now - new Date(r.last)) / DAY < cfg.campaign.reminderEveryDays) continue;
      await send({
        to: addressOf(cfg, r.reviewer),
        subject: `Reminder: ${r.n} access review item${r.n === 1 ? '' : 's'} due ${c.due_at.slice(0, 10)}`,
        text: `Hello ${r.reviewer},\n\nYou still have ${r.n} item${r.n === 1 ? '' : 's'} to review.\n\nReview here: ${cfg.publicUrl}/\n`,
      });
      db.prepare("UPDATE items SET last_reminded = ? WHERE campaign_id = ? AND reviewer = ? AND status = 'open'").run(at, c.id, r.reviewer);
      audit(db, 'bot', 'mail.reminder', { campaign: c.id, reviewer: r.reviewer, items: r.n }, at);
      out.reminded.push({ reviewer: r.reviewer, items: r.n });
    }
  }
  return out;
}
