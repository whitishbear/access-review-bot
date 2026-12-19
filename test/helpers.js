// Test fixtures: a tiny Northwind and a fake identity provider in memory.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';

export const HR_CSV = `username,first,last,dept,title,manager,roles,status
alice.chen,Alice,Chen,epd,VP Engineering,,manager,active
bob.martin,Bob,Martin,epd,Software Engineer,alice.chen,,active
carol.nguyen,Carol,Nguyen,ga,Controller,,manager;finance-approver,active
erin.walsh,Erin,Walsh,ga,IT Administrator,carol.nguyen,it-admin,active
frank.diaz,Frank,Diaz,marketing,Marketing Specialist,leah.morgan,,leaver
leah.morgan,Leah,Morgan,marketing,Head of Marketing,,manager,active
paul.ng,Paul,Ng,ga,HR Manager,thomas.wood,manager;hr-admin,active
thomas.wood,Thomas,Wood,ga,CFO,,manager;finance-approver,active
`;

export function setup({ hr = HR_CSV, campaign = {}, dormantDays = 90 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'arb-'));
  const hrCsv = join(dir, 'employees.csv');
  writeFileSync(hrCsv, hr);
  const base = loadConfig();
  const cfg = {
    ...base,
    hrCsv,
    dbPath: ':memory:',
    reportsDir: join(dir, 'reports'),
    dormantDays,
    sessionSecret: 'x'.repeat(40),
    publicUrl: 'http://localhost:3007',
    campaign: { ...base.campaign, exclusions: [], ...campaign },
  };
  const db = openDb(':memory:');
  const mails = [];
  const send = async (m) => { mails.push(m); return {}; };
  return { dir, cfg, db, mails, send };
}

/** A fake Keycloak: users with roles and groups, plus call records for revokes. */
export function fakeKeycloak(users, { since = true } = {}) {
  const state = structuredClone(users);
  const calls = [];
  return {
    source: 'keycloak',
    calls,
    state,
    async collect() {
      const accounts = state.map((u) => ({
        source: 'keycloak', id: `id-${u.username}`, username: u.username, displayName: u.username, email: '',
        enabled: u.enabled !== false, createdAt: u.createdAt ?? '2025-01-01T00:00:00.000Z',
        lastLogin: u.lastLogin ?? null, lastLoginKnown: since, lastLoginClient: null, department: '', manager: '',
      }));
      const entitlements = state.flatMap((u) => [
        ...(u.roles || []).map((r) => ({ source: 'keycloak', accountId: `id-${u.username}`, username: u.username, kind: 'role', name: r, role: r, app: null, ref: r, grantedBy: null })),
        ...(u.groups || []).map((g) => ({ source: 'keycloak', accountId: `id-${u.username}`, username: u.username, kind: 'group', name: g, role: null, app: null, ref: `g-${g}`, grantedBy: null })),
      ]);
      return { accounts, entitlements, evidence: { signInEvents: since, adminEvents: true } };
    },
    async removeRole(id, role) {
      calls.push(['removeRole', id, role]);
      const u = state.find((x) => `id-${x.username}` === id);
      u.roles = u.roles.filter((r) => r !== role);
    },
    async removeGroup(id, ref) {
      calls.push(['removeGroup', id, ref]);
      const u = state.find((x) => `id-${x.username}` === id);
      u.groups = u.groups.filter((g) => `g-${g}` !== ref);
    },
    async disable(id) {
      calls.push(['disable', id]);
      state.find((x) => `id-${x.username}` === id).enabled = false;
    },
  };
}

/** The tiny Northwind as HR says it should be (birthright groups + HR roles). */
export const CLEAN = [
  { username: 'alice.chen', roles: ['manager'], groups: ['EPD'] },
  { username: 'bob.martin', roles: [], groups: ['EPD'] },
  { username: 'carol.nguyen', roles: ['manager', 'finance-approver'], groups: ['G&A'] },
  { username: 'erin.walsh', roles: ['it-admin'], groups: ['G&A'] },
  { username: 'frank.diaz', roles: [], groups: [], enabled: false },
  { username: 'leah.morgan', roles: ['manager'], groups: ['Marketing'] },
  { username: 'paul.ng', roles: ['manager', 'hr-admin'], groups: ['G&A'] },
  { username: 'thomas.wood', roles: ['manager', 'finance-approver'], groups: ['G&A'] },
];

export const withDrift = (users, edits) => users.map((u) => ({ ...u, ...(edits[u.username] || {}) })).concat(edits._add || []);
