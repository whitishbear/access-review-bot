import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHr, withRoleRemoved } from '../src/hr.js';
import { HR_CSV } from './helpers.js';

test('parses the HR feed, roles split on ;', () => {
  const hr = parseHr(HR_CSV);
  assert.equal(hr.people.length, 8);
  assert.deepEqual(hr.byUsername.get('carol.nguyen').roles, ['manager', 'finance-approver']);
  assert.equal(hr.byUsername.get('alice.chen').manager, null);
  assert.equal(hr.byUsername.get('frank.diaz').status, 'leaver');
});

test('removing a role changes only that line and keeps Windows line endings', () => {
  const crlf = HR_CSV.replace(/\n/g, '\r\n');
  const r = withRoleRemoved(crlf, 'carol.nguyen', 'finance-approver');
  assert.ok(r.changed);
  assert.ok(r.text.includes('carol.nguyen,Carol,Nguyen,ga,Controller,,manager,active\r\n'));
  assert.equal(r.text.split('\r\n').length, crlf.split('\r\n').length);
  const before = crlf.split('\r\n');
  const after = r.text.split('\r\n');
  assert.equal(after.filter((l, i) => l !== before[i]).length, 1);
  const last = withRoleRemoved(r.text, 'carol.nguyen', 'manager');
  assert.ok(last.text.includes('carol.nguyen,Carol,Nguyen,ga,Controller,,,active'));
  assert.equal(withRoleRemoved(crlf, 'bob.martin', 'it-admin').changed, false);
});
