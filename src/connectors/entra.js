// Microsoft Graph, read only (User.Read.All + Application.Read.All, see
// iam-lab terraform/entra/access-review.tf). Roles are app roles on the
// "Northwind ..." enterprise apps from project 2.
//
// Entra ID Free has no signInActivity (last sign-in needs P1), so lastLogin
// stays unknown here. Revokes in Entra are listed as manual steps (or HR
// changes): the bot has no write permission in the tenant.
//
// Not tested against a live tenant (see HANDOVER.md).

const GRAPH = 'https://graph.microsoft.com/v1.0';

export function entraConnector({ tenantId, clientId, clientSecret }, fetchImpl = fetch) {
  let cached = { token: null, exp: 0 };

  async function token() {
    if (cached.token && Date.now() < cached.exp - 60_000) return cached.token;
    const res = await fetchImpl(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret,
        scope: 'https://graph.microsoft.com/.default',
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Entra token request failed (${res.status}): ${body.error_description || body.error || 'no detail'}`);
    cached = { token: body.access_token, exp: Date.now() + body.expires_in * 1000 };
    return cached.token;
  }

  async function all(url) {
    const out = [];
    let next = url.startsWith('http') ? url : `${GRAPH}${url}`;
    while (next) {
      const res = await fetchImpl(next, { headers: { Authorization: `Bearer ${await token()}` } });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Graph GET ${next} failed (${res.status}): ${body.error?.message || 'no detail'}`);
      out.push(...body.value);
      next = body['@odata.nextLink'] ?? null;
    }
    return out;
  }

  return {
    source: 'entra',

    async collect() {
      const users = await all('/users?$select=id,userPrincipalName,displayName,mail,accountEnabled,createdDateTime,department&$top=999');
      const accounts = users.map((u) => ({
        source: 'entra',
        id: u.id,
        username: u.userPrincipalName,
        displayName: u.displayName ?? '',
        email: u.mail ?? '',
        enabled: u.accountEnabled !== false,
        createdAt: u.createdDateTime ?? null,
        lastLogin: null,
        lastLoginKnown: false, // signInActivity needs Entra ID P1
        lastLoginClient: null,
        department: u.department ?? '',
        manager: '',
      }));
      const byId = new Map(accounts.map((a) => [a.id, a]));
      const apps = await all(`/servicePrincipals?$filter=${encodeURIComponent("startswith(displayName,'Northwind ')")}&$select=id,displayName,appRoles`);
      const entitlements = [];
      for (const sp of apps) {
        const roles = new Map((sp.appRoles || []).map((r) => [r.id, r.value]));
        for (const a of await all(`/servicePrincipals/${sp.id}/appRoleAssignedTo?$top=999`)) {
          const acct = byId.get(a.principalId);
          if (!acct || a.principalType !== 'User') continue;
          const role = roles.get(a.appRoleId) ?? 'access'; // default role = plain assignment
          entitlements.push({
            source: 'entra', accountId: acct.id, username: acct.username, kind: 'role', name: role, role,
            app: sp.displayName, ref: a.id, grantedBy: a.createdDateTime ? { at: a.createdDateTime } : null,
          });
        }
      }
      return { accounts, entitlements, evidence: { signInEvents: false, adminEvents: false } };
    },

    // Read only on purpose: see the comment at the top.
    removeRole: undefined,
    removeGroup: undefined,
    disable: undefined,
  };
}
