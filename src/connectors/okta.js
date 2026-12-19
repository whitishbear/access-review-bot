// Okta Management API with an API token (SSWS). Okta has no realm roles, so
// project 2 made roles and departments groups: nw-role-<role>, nw-dept-<key>.
// Okta keeps lastLogin on every user, so dormant accounts need no extra setup.
//
// Not tested against a live Okta org (see HANDOVER.md).

const ACTIVE = new Set(['ACTIVE', 'PASSWORD_EXPIRED', 'LOCKED_OUT', 'RECOVERY', 'PROVISIONED']);

export function oktaConnector({ orgUrl, token }, fetchImpl = fetch) {
  async function request(method, url) {
    const res = await fetchImpl(url.startsWith('http') ? url : `${orgUrl}${url}`, {
      method,
      headers: { Authorization: `SSWS ${token}`, Accept: 'application/json' },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Okta ${method} ${url} failed (${res.status}): ${text.slice(0, 300)}`);
    return { body: text ? JSON.parse(text) : null, link: res.headers.get('link') || '' };
  }

  async function all(path) {
    const out = [];
    let url = path;
    while (url) {
      const { body, link } = await request('GET', url);
      out.push(...body);
      url = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
    }
    return out;
  }

  return {
    source: 'okta',

    async collect() {
      const users = await all('/api/v1/users?limit=200');
      const groups = (await all('/api/v1/groups?q=nw-&limit=200')).filter((g) => /^nw-(role|dept)-/.test(g.profile?.name));
      const accounts = users.map((u) => ({
        source: 'okta',
        id: u.id,
        username: u.profile.login,
        displayName: [u.profile.firstName, u.profile.lastName].filter(Boolean).join(' '),
        email: u.profile.email ?? '',
        enabled: ACTIVE.has(u.status),
        createdAt: u.created ?? null,
        lastLogin: u.lastLogin ?? null,
        lastLoginKnown: true,
        lastLoginClient: null,
        department: u.profile.department ?? '',
        manager: u.profile.manager ?? '',
      }));
      const byId = new Map(accounts.map((a) => [a.id, a]));
      const entitlements = [];
      for (const g of groups) {
        const name = g.profile.name;
        const isRole = name.startsWith('nw-role-');
        for (const m of await all(`/api/v1/groups/${g.id}/users?limit=200`)) {
          const a = byId.get(m.id);
          if (!a) continue;
          entitlements.push({
            source: 'okta', accountId: a.id, username: a.username, kind: isRole ? 'role' : 'group',
            name, role: isRole ? name.slice('nw-role-'.length) : null, dept: isRole ? null : name.slice('nw-dept-'.length),
            app: null, ref: g.id, grantedBy: null,
          });
        }
      }
      return { accounts, entitlements, evidence: { signInEvents: true, adminEvents: false } };
    },

    removeGroup: (accountId, groupId) => request('DELETE', `/api/v1/groups/${groupId}/users/${accountId}`),
    removeRole: undefined, // roles are groups in Okta: removeGroup does it
    disable: (accountId) => request('POST', `/api/v1/users/${accountId}/lifecycle/suspend`),
  };
}
