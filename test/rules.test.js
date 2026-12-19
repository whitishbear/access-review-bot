import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../src/collect.js';
import { runRules } from '../src/rules/index.js';
import { setup, fakeKeycloak, CLEAN, withDrift } from './helpers.js';

const NOW = new Date('2026-12-17T12:00:00Z');

async function findingsFor(users, opts = {}) {
  const t = setup(opts);
  const sources = opts.sources ?? [fakeKeycloak(users)];
  const snap = await collect(t.db, t.cfg, { now: opts.now ?? NOW, sources });
  return runRules(snap, t.cfg, { now: opts.now ?? NOW, previous: opts.previous ?? null }).findings;
}
const recentLogins = (users) => users.map((u) => ({ ...u, lastLogin: '2026-12-10T00:00:00Z' }));

test('a lab that matches HR has no findings', async () => {
  assert.deepEqual(await findingsFor(recentLogins(CLEAN)), []);
});

test('a role granted by hand is flagged, high when privileged', async () => {
  const f = await findingsFor(recentLogins(withDrift(CLEAN, { 'bob.martin': { roles: ['it-admin'] }, 'leah.morgan': { roles: ['manager', 'new-role'] } })));
  const bob = f.find((x) => x.username === 'bob.martin');
  assert.equal(bob.rule, 'not-in-hr');
  assert.equal(bob.severity, 'high');
  assert.equal(bob.entitlementKey, 'role:it-admin');
  // A role the policy doesn't know counts as privileged.
  assert.equal(f.find((x) => x.username === 'leah.morgan').severity, 'high');
});

test('a group from another department is flagged, birthright group is not', async () => {
  const f = await findingsFor(recentLogins(withDrift(CLEAN, { 'bob.martin': { groups: ['EPD', 'Sales'] } })));
  assert.equal(f.length, 1);
  assert.equal(f[0].entitlementKey, 'group:Sales');
  assert.equal(f[0].severity, 'medium');
});

test('an enabled account HR does not know is an orphan, critical with privileges', async () => {
  const f = await findingsFor(recentLogins(withDrift(CLEAN, { _add: [{ username: 'temp.contractor', roles: ['it-admin'], groups: [] }] })));
  const o = f.find((x) => x.rule === 'orphan-account');
  assert.equal(o.username, 'temp.contractor');
  assert.equal(o.severity, 'critical');
});

test('a leaver still enabled is critical; a disabled leaver with nothing is fine', async () => {
  assert.equal((await findingsFor(recentLogins(CLEAN))).length, 0);
  const f = await findingsFor(recentLogins(withDrift(CLEAN, { 'frank.diaz': { enabled: true } })));
  assert.equal(f[0].rule, 'leaver-with-access');
  assert.equal(f[0].severity, 'critical');
});

test('separation of duties conflict, across identity providers', async () => {
  const okta = {
    source: 'okta',
    async collect() {
      return {
        accounts: [{ source: 'okta', id: 'o1', username: 'erin.walsh@gilbertobi.com', displayName: 'Erin', enabled: true, createdAt: '2025-01-01T00:00:00Z', lastLogin: '2026-12-10T00:00:00Z', lastLoginKnown: true }],
        entitlements: [{ source: 'okta', accountId: 'o1', username: 'erin.walsh@gilbertobi.com', kind: 'role', name: 'nw-role-finance-approver', role: 'finance-approver', app: null, ref: 'g1' }],
        evidence: {},
      };
    },
  };
  const f = await findingsFor(recentLogins(CLEAN), { sources: [fakeKeycloak(recentLogins(CLEAN)), okta] });
  const sod = f.filter((x) => x.rule === 'sod-conflict');
  assert.equal(sod.length, 2); // it-admin in Keycloak, finance-approver in Okta
  assert.deepEqual(sod.map((x) => x.source).sort(), ['keycloak', 'okta']);
  assert.ok(f.some((x) => x.rule === 'not-in-hr' && x.source === 'okta'));
});

test('dormant: needs enough evidence, skips new joiners, is high with privileges', async () => {
  // Evidence starts today: nobody is dormant yet.
  assert.equal((await findingsFor(CLEAN)).filter((x) => x.rule === 'dormant' && x.severity !== 'low').length, 0);

  // 100 days later, nobody has signed in.
  const t = setup();
  const kc = fakeKeycloak(withDrift(CLEAN, { 'bob.martin': { lastLogin: '2027-03-01T00:00:00Z' }, 'leah.morgan': { createdAt: '2027-03-01T00:00:00Z' } }));
  await collect(t.db, t.cfg, { now: NOW, sources: [kc] });
  const later = new Date('2027-03-27T12:00:00Z');
  const snap = await collect(t.db, t.cfg, { now: later, sources: [kc] });
  const f = runRules(snap, t.cfg, { now: later }).findings.filter((x) => x.rule === 'dormant');
  const who = new Map(f.map((x) => [x.username, x.severity]));
  assert.equal(who.has('bob.martin'), false); // signed in recently
  assert.equal(who.has('leah.morgan'), false); // new joiner
  assert.equal(who.has('frank.diaz'), false); // disabled leaver
  assert.equal(who.get('erin.walsh'), 'high'); // it-admin
  assert.equal(who.get('alice.chen'), 'medium'); // manager is not privileged
});

test('out of scope: Okta accounts outside the lab domain and listed exclusions', async () => {
  const okta = {
    source: 'okta',
    async collect() {
      return {
        accounts: [{ source: 'okta', id: 'o9', username: 'owner@example.net', displayName: 'Org owner', enabled: true, createdAt: '2025-01-01T00:00:00Z', lastLogin: null, lastLoginKnown: true }],
        entitlements: [],
        evidence: {},
      };
    },
  };
  const users = recentLogins(withDrift(CLEAN, { _add: [{ username: 'break.glass', roles: ['it-admin'], groups: [] }] }));
  const f = await findingsFor(users, {
    sources: [fakeKeycloak(users), okta],
    campaign: { exclusions: [{ source: 'keycloak', username: 'break.glass', reason: 'emergency admin' }] },
  });
  assert.deepEqual(f, []);
});

test('mover: department changed since the previous snapshot', async () => {
  const t = setup();
  const kc = fakeKeycloak(recentLogins(CLEAN));
  const before = await collect(t.db, t.cfg, { now: NOW, sources: [kc] });
  const moved = { ...before, hr: before.hr.map((p) => (p.username === 'erin.walsh' ? { ...p, dept: 'epd' } : p)) };
  const f = runRules(moved, t.cfg, { now: NOW, previous: before }).findings;
  assert.ok(f.some((x) => x.rule === 'mover' && x.username === 'erin.walsh' && /from G&A to EPD/.test(x.message)));
});
