import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHr } from '../src/hr.js';
import { managementChain, routeReviewer, escalationTarget } from '../src/campaign/routing.js';
import { setup, HR_CSV } from './helpers.js';

const { cfg } = setup();
const hr = parseHr(HR_CSV).byUsername;
const item = (person, role) => ({ username: person, person, role, kind: 'role' });

test('management chain walks up and stops at the top', () => {
  assert.deepEqual(managementChain(hr, 'erin.walsh'), ['carol.nguyen']);
  assert.deepEqual(managementChain(hr, 'paul.ng'), ['thomas.wood']);
  assert.deepEqual(managementChain(hr, 'alice.chen'), []);
});

test('stage 1 goes to the manager; heads of department go to a fallback reviewer', () => {
  assert.equal(routeReviewer(hr, cfg, item('bob.martin', 'it-admin'), 1).username, 'alice.chen');
  const r = routeReviewer(hr, cfg, item('alice.chen', 'manager'), 1);
  assert.equal(r.username, 'thomas.wood');
  assert.equal(r.why, 'fallback reviewer');
});

test('nobody reviews their own access', () => {
  // thomas.wood is the first fallback, so his own access skips to the next.
  assert.equal(routeReviewer(hr, cfg, item('thomas.wood', 'manager'), 1).username, 'carol.nguyen');
  // erin owns it-admin; for her own it-admin the second check goes up her chain,
  // and must not be carol, who did stage 1.
  const s2 = routeReviewer(hr, cfg, item('erin.walsh', 'it-admin'), 2, ['carol.nguyen']);
  assert.notEqual(s2.username, 'erin.walsh');
  assert.notEqual(s2.username, 'carol.nguyen');
  assert.equal(s2.username, 'thomas.wood');
});

test('stage 2 goes to the role owner', () => {
  const r = routeReviewer(hr, cfg, item('bob.martin', 'it-admin'), 2, ['alice.chen']);
  assert.equal(r.username, 'erin.walsh');
  assert.equal(r.why, 'owner of it-admin');
});

test('an account nobody in HR owns goes to the account reviewer', () => {
  const r = routeReviewer(hr, cfg, { username: 'temp.contractor', person: null, kind: 'account' }, 1);
  assert.equal(r.username, 'erin.walsh');
});

test('leavers never review', () => {
  const hr2 = new Map(hr);
  hr2.set('alice.chen', { ...hr.get('alice.chen'), status: 'leaver' });
  assert.equal(routeReviewer(hr2, cfg, item('bob.martin', 'it-admin'), 1).username, 'thomas.wood');
});

test('escalation goes to the reviewer\'s manager', () => {
  assert.equal(escalationTarget(hr, cfg, { reviewer: 'erin.walsh', person: 'bob.martin' }, ['erin.walsh']).username, 'carol.nguyen');
});
