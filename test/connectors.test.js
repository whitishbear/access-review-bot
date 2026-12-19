// Okta and Entra ID could not be tested live, so these check the API calls and
// the mapping against responses shaped like the documented ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oktaConnector } from '../src/connectors/okta.js';
import { entraConnector } from '../src/connectors/entra.js';

const json = (body, headers = {}) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } });

test('Okta: users with lastLogin, nw-role groups become roles, pages are followed', async () => {
  const seen = [];
  const fake = async (url, init) => {
    seen.push(`${init.method} ${url}`);
    assert.equal(init.headers.Authorization, 'SSWS tok');
    if (url.endsWith('/api/v1/users?limit=200')) {
      return json([{ id: 'u1', status: 'ACTIVE', created: '2025-01-01T00:00:00Z', lastLogin: '2026-12-01T00:00:00Z', profile: { login: 'erin.walsh@gilbertobi.com', firstName: 'Erin', lastName: 'Walsh', email: 'erin.walsh@gilbertobi.com' } }],
        { link: '<https://org.okta.com/api/v1/users?after=u1&limit=200>; rel="next"' });
    }
    if (url.includes('users?after=u1')) return json([{ id: 'u2', status: 'SUSPENDED', profile: { login: 'frank.diaz@gilbertobi.com' } }]);
    if (url.includes('/api/v1/groups?q=nw-')) return json([{ id: 'g1', profile: { name: 'nw-role-it-admin' } }, { id: 'g2', profile: { name: 'nw-dept-ga' } }, { id: 'g3', profile: { name: 'nw-other' } }]);
    if (url.includes('/groups/g1/users')) return json([{ id: 'u1' }]);
    if (url.includes('/groups/g2/users')) return json([{ id: 'u1' }, { id: 'u2' }]);
    if (init.method === 'DELETE' || init.method === 'POST') return new Response(null, { status: 204 });
    throw new Error(`unexpected ${url}`);
  };
  const okta = oktaConnector({ orgUrl: 'https://org.okta.com', token: 'tok' }, fake);
  const got = await okta.collect();
  assert.equal(got.accounts.length, 2);
  assert.equal(got.accounts[0].lastLogin, '2026-12-01T00:00:00Z');
  assert.equal(got.accounts[1].enabled, false);
  const roles = got.entitlements.filter((e) => e.kind === 'role');
  assert.deepEqual(roles.map((e) => [e.username, e.role]), [['erin.walsh@gilbertobi.com', 'it-admin']]);
  assert.deepEqual(got.entitlements.filter((e) => e.kind === 'group').map((e) => e.dept), ['ga', 'ga']);
  await okta.removeGroup('u1', 'g1');
  await okta.disable('u2');
  assert.ok(seen.includes('DELETE https://org.okta.com/api/v1/groups/g1/users/u1'));
  assert.ok(seen.includes('POST https://org.okta.com/api/v1/users/u2/lifecycle/suspend'));
});

test('Entra: app role assignments on Northwind apps, last sign-in unknown, read only', async () => {
  const fake = async (url, init = {}) => {
    if (url.includes('login.microsoftonline.com/tid/oauth2/v2.0/token')) {
      assert.match(init.body.toString(), /scope=https%3A%2F%2Fgraph\.microsoft\.com%2F\.default/);
      return json({ access_token: 'at', expires_in: 3600 });
    }
    if (url.endsWith('/users?page=2')) return json({ value: [{ id: 'e2', userPrincipalName: 'admin@contoso.onmicrosoft.com', accountEnabled: true }] });
    if (url.includes('/users?')) return json({ value: [{ id: 'e1', userPrincipalName: 'carol.nguyen@gilbertobi.com', displayName: 'Carol', accountEnabled: true }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users?page=2' });
    if (url.includes('/servicePrincipals?')) {
      assert.match(decodeURIComponent(url), /startswith\(displayName,'Northwind '\)/);
      return json({ value: [{ id: 'sp1', displayName: 'Northwind One App (OIDC)', appRoles: [{ id: 'r1', value: 'finance-approver' }, { id: 'r2', value: 'employee' }] }] });
    }
    if (url.includes('/servicePrincipals/sp1/appRoleAssignedTo')) {
      return json({ value: [
        { id: 'a1', principalId: 'e1', principalType: 'User', appRoleId: 'r1', createdDateTime: '2026-12-01T00:00:00Z' },
        { id: 'a2', principalId: 'e1', principalType: 'User', appRoleId: 'r2' },
        { id: 'a3', principalId: 'grp', principalType: 'Group', appRoleId: 'r1' },
      ] });
    }
    throw new Error(`unexpected ${url}`);
  };
  const entra = entraConnector({ tenantId: 'tid', clientId: 'c', clientSecret: 's' }, fake);
  const got = await entra.collect();
  assert.equal(got.accounts.length, 2);
  assert.ok(got.accounts.every((a) => a.lastLoginKnown === false));
  assert.deepEqual(got.entitlements.map((e) => `${e.role}@${e.app}`), ['finance-approver@Northwind One App (OIDC)', 'employee@Northwind One App (OIDC)']);
  assert.equal(entra.removeRole, undefined);
  assert.equal(entra.disable, undefined);
});
