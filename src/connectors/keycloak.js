// Keycloak admin API, as the access-review-bot service account (client
// credentials). Its roles: realm-management view-users, view-events and
// manage-users. Reads everything the review needs; writes only when a
// campaign's revokes are applied.

const HIDDEN_ROLES = /^(default-roles-.*|offline_access|uma_authorization)$/;

export function keycloakConnector({ issuer, adminUrl, botClientId, botClientSecret }, fetchImpl = fetch) {
  let cached = { token: null, exp: 0 };

  async function token() {
    if (cached.token && Date.now() < cached.exp - 30_000) return cached.token;
    const res = await fetchImpl(`${issuer}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: botClientId, client_secret: botClientSecret }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Keycloak token request failed (${res.status}): ${body.error_description || body.error || 'no detail'}`);
    cached = { token: body.access_token, exp: Date.now() + body.expires_in * 1000 };
    return cached.token;
  }

  async function call(method, path, body) {
    const res = await fetchImpl(`${adminUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Keycloak ${method} ${path} failed (${res.status}): ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }

  async function pages(path, size = 100) {
    const out = [];
    const sep = path.includes('?') ? '&' : '?';
    for (let first = 0; ; first += size) {
      const page = await call('GET', `${path}${sep}first=${first}&max=${size}`);
      out.push(...page);
      if (page.length < size) return out;
    }
  }

  // Who granted each role or group, from admin events (needs "include
  // representation" on, which access-review.tf sets). Latest grant wins.
  async function grants() {
    const events = await pages('/admin-events?resourceTypes=REALM_ROLE_MAPPING&resourceTypes=GROUP_MEMBERSHIP&operationTypes=CREATE', 500);
    const out = new Map(); // "userId|role:name" or "userId|group:name" -> grant
    for (const e of events.sort((a, b) => a.time - b.time)) {
      const m = /^users\/([^/]+)\/(role-mappings\/realm|groups\/([^/]+))$/.exec(e.resourcePath || '');
      if (!m) continue;
      const by = {
        at: new Date(e.time).toISOString(),
        actorUserId: e.authDetails?.userId ?? null,
        actorRealm: e.authDetails?.realmId ?? null,
        ip: e.authDetails?.ipAddress ?? null,
      };
      let rep = [];
      try {
        rep = [].concat(JSON.parse(e.representation || '[]'));
      } catch { /* no details */ }
      if (m[3]) {
        const name = rep[0]?.name;
        if (name) out.set(`${m[1]}|group:${name}`, by);
      } else {
        for (const r of rep) if (r?.name) out.set(`${m[1]}|role:${r.name}`, by);
      }
    }
    return out;
  }

  return {
    source: 'keycloak',

    async collect() {
      const realm = await call('GET', '/events/config');
      const users = (await pages('/users?briefRepresentation=false')).filter(
        (u) => !u.serviceAccountClientLink && !u.username.startsWith('service-account-'),
      );
      const groups = await call('GET', '/groups?briefRepresentation=true&max=1000');
      const memberOf = new Map();
      for (const g of groups) {
        for (const m of await pages(`/groups/${g.id}/members?briefRepresentation=true`)) {
          memberOf.set(m.id, [...(memberOf.get(m.id) || []), g]);
        }
      }
      const granted = realm.adminEventsEnabled ? await grants() : new Map();

      const accounts = [];
      const entitlements = [];
      for (const u of users) {
        const attr = (k) => u.attributes?.[k]?.[0] ?? '';
        const [last] = realm.eventsEnabled ? await call('GET', `/events?type=LOGIN&user=${u.id}&max=1`) : [];
        accounts.push({
          source: 'keycloak',
          id: u.id,
          username: u.username,
          displayName: [u.firstName, u.lastName].filter(Boolean).join(' ') || u.username,
          email: u.email ?? '',
          enabled: u.enabled !== false,
          createdAt: u.createdTimestamp ? new Date(u.createdTimestamp).toISOString() : null,
          lastLogin: last ? new Date(last.time).toISOString() : null,
          lastLoginKnown: realm.eventsEnabled === true,
          lastLoginClient: last?.clientId ?? null,
          department: attr('department'),
          manager: attr('manager'),
        });
        const roles = await call('GET', `/users/${u.id}/role-mappings/realm`);
        for (const r of roles) {
          if (HIDDEN_ROLES.test(r.name)) continue;
          entitlements.push({
            source: 'keycloak', accountId: u.id, username: u.username, kind: 'role', name: r.name, role: r.name,
            app: null, ref: r.name, grantedBy: granted.get(`${u.id}|role:${r.name}`) ?? null,
          });
        }
        for (const g of memberOf.get(u.id) || []) {
          entitlements.push({
            source: 'keycloak', accountId: u.id, username: u.username, kind: 'group', name: g.name, role: null,
            app: null, ref: g.id, grantedBy: granted.get(`${u.id}|group:${g.name}`) ?? null,
          });
        }
      }
      return {
        accounts,
        entitlements,
        evidence: {
          signInEvents: realm.eventsEnabled === true,
          adminEvents: realm.adminEventsEnabled === true && realm.adminEventsDetailsEnabled === true,
          eventsExpirationDays: realm.eventsExpiration ? Math.round(realm.eventsExpiration / 86400) : null,
        },
      };
    },

    // --- Remediation (only after a reviewer's revoke and your "yes") ---------

    // The role's representation comes from the user's own mappings, so the
    // bot needs no view-realm permission.
    async removeRole(accountId, roleName) {
      const role = (await call('GET', `/users/${accountId}/role-mappings/realm`)).find((r) => r.name === roleName);
      if (role) await call('DELETE', `/users/${accountId}/role-mappings/realm`, [role]);
    },

    removeGroup: (accountId, groupId) => call('DELETE', `/users/${accountId}/groups/${groupId}`),

    async disable(accountId) {
      const user = await call('GET', `/users/${accountId}`);
      await call('PUT', `/users/${accountId}`, { ...user, enabled: false });
      await call('POST', `/users/${accountId}/logout`); // end every session too
    },
  };
}
