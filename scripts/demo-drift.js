// Demo only: makes the kind of access drift a review should catch, the way an
// admin would by hand in the Keycloak console. Uses the master realm admin
// (the lab's KC_BOOTSTRAP_ADMIN_*), so admin events show a person did it.
//
//   $env:DEMO_ADMIN_USER='admin'; $env:DEMO_ADMIN_PASSWORD='...'
//   npm run demo:drift            # make the drift
//   npm run demo:drift -- --undo  # put everything back
//
// What it does:
//   1. bob.martin (Software Engineer) gets it-admin        -> not-in-hr (high)
//   2. erin.walsh (IT Administrator) gets finance-approver -> not-in-hr + SoD conflict
//   3. new account temp.contractor with it-admin           -> orphan account (critical)
//   4. maya.singh (EPD) is also put in the Sales group     -> wrong department group
const issuer = process.env.KEYCLOAK_ISSUER;
const user = process.env.DEMO_ADMIN_USER;
const password = process.env.DEMO_ADMIN_PASSWORD;
if (!issuer || !user || !password) {
  console.error('Set KEYCLOAK_ISSUER (in .env), DEMO_ADMIN_USER and DEMO_ADMIN_PASSWORD (the lab admin) first.');
  process.exit(1);
}
const base = issuer.replace(/\/realms\/.*$/, '');
const realm = issuer.split('/realms/')[1];
const admin = `${base}/admin/realms/${realm}`;
const undo = process.argv.includes('--undo');

const tokenRes = await fetch(`${base}/realms/master/protocol/openid-connect/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: user, password }),
});
if (!tokenRes.ok) throw new Error(`Admin sign-in failed (${tokenRes.status})`);
const { access_token: token } = await tokenRes.json();

async function call(method, path, body) {
  const res = await fetch(`${admin}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok && res.status !== 409) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
const findUser = async (u) => (await call('GET', `/users?username=${u}&exact=true`))[0];
const role = (name) => call('GET', `/roles/${name}`);

async function setRole(username, name, on) {
  const u = await findUser(username);
  if (!u) return console.log(`  skip: no user ${username}`);
  await call(on ? 'POST' : 'DELETE', `/users/${u.id}/role-mappings/realm`, [await role(name)]);
  console.log(`  ${on ? 'granted' : 'removed'} ${name} ${on ? 'to' : 'from'} ${username}`);
}

await setRole('bob.martin', 'it-admin', !undo);
await setRole('erin.walsh', 'finance-approver', !undo);

const temp = await findUser('temp.contractor');
if (!undo && !temp) {
  await call('POST', '/users', { username: 'temp.contractor', firstName: 'Temp', lastName: 'Contractor', email: 'temp.contractor@gilbertobi.com', enabled: true });
  console.log('  created temp.contractor');
  await setRole('temp.contractor', 'it-admin', true);
} else if (undo && temp) {
  await call('DELETE', `/users/${temp.id}`);
  console.log('  deleted temp.contractor');
}

const maya = await findUser('maya.singh');
const sales = (await call('GET', '/groups?search=Sales&exact=true'))[0];
if (maya && sales) {
  await call(undo ? 'DELETE' : 'PUT', `/users/${maya.id}/groups/${sales.id}`);
  console.log(`  ${undo ? 'removed maya.singh from' : 'added maya.singh to'} Sales`);
}
console.log(undo ? 'Drift undone.' : 'Drift made. Now: npm run findings');
