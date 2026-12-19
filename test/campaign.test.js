import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startCampaign } from '../src/campaign/start.js';
import { decide, DecisionError } from '../src/campaign/decide.js';
import { remind } from '../src/campaign/remind.js';
import { closeCampaign, remediationPlan } from '../src/campaign/close.js';
import { applyCampaign } from '../src/campaign/apply.js';
import { collect } from '../src/collect.js';
import { writeReport } from '../src/report.js';
import { verifyAudit } from '../src/audit.js';
import { setup, fakeKeycloak, CLEAN, withDrift } from './helpers.js';

const T0 = new Date('2026-12-17T12:00:00Z');
const days = (n) => new Date(T0.getTime() + n * 86_400_000);
const DRIFT = withDrift(CLEAN.map((u) => ({ ...u, lastLogin: '2026-12-10T00:00:00Z' })), {
  'bob.martin': { roles: ['it-admin'], groups: ['EPD', 'Sales'] },
  _add: [{ username: 'temp.contractor', roles: ['it-admin'], groups: [] }],
});

async function started() {
  const t = setup();
  const kc = fakeKeycloak(DRIFT);
  t.kc = kc;
  const snap = await collect(t.db, t.cfg, { now: T0, sources: [kc] });
  t.campaign = await startCampaign(t.db, t.cfg, t.send, { now: T0, name: 'Test review', snapshot: snap });
  t.items = () => t.db.prepare('SELECT * FROM items WHERE campaign_id = ? ORDER BY id').all(t.campaign.id);
  t.find = (u, e) => t.items().find((i) => i.username === u && i.entitlement === e);
  return t;
}

test('one item per non-birthright access, plus orphan accounts; one email per reviewer', async () => {
  const t = await started();
  const items = t.items();
  const keys = items.map((i) => `${i.username}:${i.entitlement}`).sort();
  assert.deepEqual(keys, [
    'alice.chen:manager', 'bob.martin:Sales', 'bob.martin:it-admin', 'carol.nguyen:finance-approver', 'carol.nguyen:manager',
    'erin.walsh:it-admin', 'leah.morgan:manager', 'paul.ng:hr-admin', 'paul.ng:manager',
    'temp.contractor:account', 'thomas.wood:finance-approver', 'thomas.wood:manager',
  ]);
  assert.equal(t.find('bob.martin', 'it-admin').risk, 'high');
  assert.equal(t.find('bob.martin', 'it-admin').reviewer, 'alice.chen');
  assert.equal(t.find('temp.contractor', 'account').risk, 'critical');
  assert.equal(t.find('temp.contractor', 'account').reviewer, 'erin.walsh');
  const reviewers = new Set(items.map((i) => i.reviewer));
  assert.equal(t.mails.length, reviewers.size);
  assert.ok(t.mails.every((m) => m.to.endsWith('@gilbertobi.com')));
  await assert.rejects(startCampaign(t.db, t.cfg, t.send, { now: T0 }), /still open/);
});

test('decisions: only your items, comments where policy asks, privileged keep goes to the owner', async () => {
  const t = await started();
  const bob = t.find('bob.martin', 'it-admin');
  await assert.rejects(decide(t.db, t.cfg, t.send, { itemId: bob.id, reviewer: 'erin.walsh', decision: 'keep', comment: 'mine now' }), DecisionError);
  await assert.rejects(decide(t.db, t.cfg, t.send, { itemId: bob.id, reviewer: 'alice.chen', decision: 'keep' }), /high risk/);
  await assert.rejects(decide(t.db, t.cfg, t.send, { itemId: bob.id, reviewer: 'alice.chen', decision: 'revoke' }), /why/);

  const r = await decide(t.db, t.cfg, t.send, { itemId: bob.id, reviewer: 'alice.chen', decision: 'keep', comment: 'On-call cover this month' });
  assert.deepEqual(r, { status: 'stage-2', nextReviewer: 'erin.walsh' });
  assert.match(t.mails.at(-1).subject, /second check/);
  const r2 = await decide(t.db, t.cfg, t.send, { itemId: bob.id, reviewer: 'erin.walsh', decision: 'revoke', comment: 'Engineers do not get IT admin' });
  assert.equal(r2.status, 'revoked');
  await assert.rejects(decide(t.db, t.cfg, t.send, { itemId: bob.id, reviewer: 'erin.walsh', decision: 'keep', comment: 'changed my mind' }), /already decided/);

  // Not privileged: one stage, no comment needed to keep.
  const mgr = t.find('alice.chen', 'manager');
  assert.equal((await decide(t.db, t.cfg, t.send, { itemId: mgr.id, reviewer: mgr.reviewer, decision: 'keep' })).status, 'kept');

  // The two stages of thomas.wood's finance-approver are two different people.
  const tw = t.find('thomas.wood', 'finance-approver');
  const s1 = await decide(t.db, t.cfg, t.send, { itemId: tw.id, reviewer: tw.reviewer, decision: 'keep' });
  assert.notEqual(s1.nextReviewer, tw.reviewer);
  assert.notEqual(s1.nextReviewer, 'thomas.wood');
});

test('reminders, escalation to the manager, then no response = revoke', async () => {
  const t = await started();
  const r1 = await remind(t.db, t.cfg, t.send, { now: days(1) });
  assert.equal(r1.reminded.length, 0);
  const r2 = await remind(t.db, t.cfg, t.send, { now: days(3) });
  assert.ok(r2.reminded.length > 0);
  assert.equal((await remind(t.db, t.cfg, t.send, { now: days(4) })).reminded.length, 0); // not again so soon

  const erinItem = t.find('temp.contractor', 'account');
  const r3 = await remind(t.db, t.cfg, t.send, { now: days(10) });
  assert.ok(r3.escalated.some((e) => e.item === erinItem.id && e.from === 'erin.walsh' && e.to === 'carol.nguyen'));
  assert.equal((await remind(t.db, t.cfg, t.send, { now: days(11) })).escalated.length, 0); // once only

  const closed = closeCampaign(t.db, t.cfg, { now: days(14) });
  assert.equal(closed.unanswered, t.items().length);
  assert.ok(t.items().every((i) => i.status === 'no-response'));
  assert.equal(closed.revokes, t.items().length);
});

test('close and apply: direct revokes, HR changes, disable, then verified by a fresh snapshot', async () => {
  const t = await started();
  const answer = async (u, e, decision, comment = 'reviewed in test') => {
    let it = t.find(u, e);
    while (it.status === 'open') {
      await decide(t.db, t.cfg, t.send, { itemId: it.id, reviewer: it.reviewer, decision, comment });
      it = t.find(u, e);
    }
  };
  for (const it of t.items()) await answer(it.username, it.entitlement, 'keep');
  // keep is final for most; now revoke-able ones are already decided, so start a fresh campaign instead.
  closeCampaign(t.db, t.cfg, { now: days(1) });

  const t2 = setup();
  const kc = fakeKeycloak(DRIFT);
  const snap = await collect(t2.db, t2.cfg, { now: T0, sources: [kc] });
  const c = await startCampaign(t2.db, t2.cfg, t2.send, { now: T0, snapshot: snap });
  const find = (u, e) => t2.db.prepare('SELECT * FROM items WHERE campaign_id = ? AND username = ? AND entitlement = ?').get(c.id, u, e);
  const decideAll = async (u, e, d) => {
    for (let it = find(u, e); it.status === 'open'; it = find(u, e)) {
      await decide(t2.db, t2.cfg, t2.send, { itemId: it.id, reviewer: it.reviewer, decision: d, comment: 'reviewed in test' });
    }
  };
  await decideAll('bob.martin', 'it-admin', 'revoke');        // not in HR -> remove in Keycloak
  await decideAll('bob.martin', 'Sales', 'revoke');           // wrong group -> remove in Keycloak
  await decideAll('carol.nguyen', 'finance-approver', 'revoke'); // in HR -> HR change
  await decideAll('temp.contractor', 'account', 'revoke');    // orphan -> disable
  for (const it of t2.db.prepare("SELECT * FROM items WHERE campaign_id = ? AND status = 'open'").all(c.id)) {
    await decideAll(it.username, it.entitlement, 'keep');
  }
  closeCampaign(t2.db, t2.cfg, { id: c.id, now: days(2) });
  const plan = remediationPlan(t2.db, c.id).map((p) => `${p.item.username}:${p.plan.action}`).sort();
  assert.deepEqual(plan, ['bob.martin:remove-group', 'bob.martin:remove-role', 'carol.nguyen:hr-change', 'temp.contractor:disable']);

  const r = await applyCampaign(t2.db, t2.cfg, { id: c.id, now: days(2), sources: [kc] });
  assert.deepEqual(kc.calls.map((x) => x[0]).sort(), ['disable', 'removeGroup', 'removeRole']);
  assert.deepEqual(r.hrChanges, ['carol.nguyen: remove finance-approver']);
  assert.deepEqual(r.verification, { snapshot: r.verification.snapshot, verified: 3, notYet: 1 });
  const proposed = readFileSync(join(t2.cfg.reportsDir, c.id, 'employees.proposed.csv'), 'utf8');
  assert.match(proposed, /carol\.nguyen,Carol,Nguyen,ga,Controller,,manager,active/);

  const rep = writeReport(t2.db, t2.cfg, c.id);
  assert.ok(rep.chain.ok);
  const md = readFileSync(join(rep.dir, 'report.md'), 'utf8');
  assert.match(md, /HR changes to make/);
  assert.match(md, /remove-role: done, verified gone/);
  assert.ok(existsSync(join(rep.dir, 'decisions.csv')));
  await assert.rejects(applyCampaign(t2.db, t2.cfg, { id: c.id, sources: [kc] }), /only a closed campaign/);
});

test('the audit log is a hash chain: editing an old entry is detected', async () => {
  const t = await started();
  assert.ok(verifyAudit(t.db).ok);
  t.db.prepare("UPDATE audit SET data = '{\"campaign\":\"forged\"}' WHERE seq = 2").run();
  const r = verifyAudit(t.db);
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, 2);
});
