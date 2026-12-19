import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/web/server.js';
import { startCampaign } from '../src/campaign/start.js';
import { collect } from '../src/collect.js';
import { setup, fakeKeycloak, CLEAN, withDrift } from './helpers.js';

// Stands in for Keycloak: /login?as=<username> signs that person in.
const fakeAuth = {
  login: (req, res) => { req.session.user = { username: req.query.as, name: req.query.as }; res.redirect('/'); },
  callback: (_req, res) => res.redirect('/'),
  logout: (req, res) => req.session.destroy(() => res.redirect('/')),
};

async function server() {
  const t = setup();
  const kc = fakeKeycloak(withDrift(CLEAN, { 'bob.martin': { roles: ['it-admin'] }, _add: [{ username: 'temp.contractor', roles: [], groups: [] }] }));
  const snap = await collect(t.db, t.cfg, { sources: [kc] });
  const c = await startCampaign(t.db, t.cfg, t.send, { snapshot: snap });
  const app = createApp({ cfg: t.cfg, db: t.db, send: t.send, auth: fakeAuth });
  const srv = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = (user) => {
    let cookie = '';
    const go = async (path, init = {}) => {
      const res = await fetch(base + path, { ...init, redirect: 'manual', headers: { ...(init.headers || {}), cookie } });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return res;
    };
    return { go, login: () => go(`/login?as=${user}`) };
  };
  return { t, c, srv, base, browser };
}

test('reviewers see only their items and decide with a CSRF token', async (tt) => {
  const s = await server();
  tt.after(() => { s.srv.closeAllConnections(); s.srv.close(); });
  const alice = s.browser('alice.chen');
  assert.match(await (await alice.go('/')).text(), /Sign in/);
  await alice.login();
  const page = await (await alice.go('/')).text();
  assert.match(page, /bob\.martin/);
  assert.doesNotMatch(page, /paul\.ng/); // paul's items belong to thomas.wood
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)[1];
  const item = s.t.db.prepare("SELECT * FROM items WHERE username = 'bob.martin'").get();

  const noToken = await alice.go(`/items/${item.id}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'decision=revoke&comment=nope' });
  assert.equal(noToken.status, 403);

  const ok = await alice.go(`/items/${item.id}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, decision: 'revoke', comment: 'Not needed for engineering' }) });
  assert.equal(ok.status, 303);
  assert.equal(s.t.db.prepare('SELECT status FROM items WHERE id = ?').get(item.id).status, 'revoked');
  assert.match(await (await alice.go('/')).text(), /Saved: revoked/);
  assert.match(await (await alice.go('/history')).text(), /Not needed for engineering/);
});

test('someone else\'s item is refused, even with a valid token', async (tt) => {
  const s = await server();
  tt.after(() => { s.srv.closeAllConnections(); s.srv.close(); });
  const erin = s.browser('erin.walsh');
  await erin.login();
  const csrf = /name="csrf" value="([^"]+)"/.exec(await (await erin.go('/')).text())[1];
  const item = s.t.db.prepare("SELECT * FROM items WHERE username = 'bob.martin'").get();
  await erin.go(`/items/${item.id}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, decision: 'keep', comment: 'sure' }) });
  assert.equal(s.t.db.prepare('SELECT status FROM items WHERE id = ?').get(item.id).status, 'open');
  assert.match(await (await erin.go('/')).text(), /not yours to review/);
});

test('campaign progress is local only, and pages carry a strict CSP', async (tt) => {
  const s = await server();
  tt.after(() => { s.srv.closeAllConnections(); s.srv.close(); });
  const res = await fetch(`${s.base}/campaigns`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
  const tunnelled = await fetch(`${s.base}/campaigns`, { headers: { 'cf-connecting-ip': '203.0.113.9' } });
  assert.equal(tunnelled.status, 404);
});
