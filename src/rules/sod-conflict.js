// Separation of duties (policy/sod.json): two roles one person must not hold
// together. Checked per person across every identity provider, because
// it-admin in Okta plus finance-approver in Keycloak is the same problem.
export default {
  id: 'sod-conflict',
  title: 'Separation of duties conflict',
  check(ctx) {
    const byPerson = new Map(); // HR username -> [{account, entitlement}]
    for (const a of ctx.accounts) {
      const p = ctx.personOf(a);
      if (!p || !a.enabled) continue;
      for (const e of ctx.entitlementsOf(a)) {
        if (e.role) byPerson.set(p.username, [...(byPerson.get(p.username) || []), { account: a, entitlement: e }]);
      }
    }
    const out = [];
    for (const [username, held] of byPerson) {
      const roles = new Set(held.map((h) => h.entitlement.role));
      for (const c of ctx.cfg.sod.conflicts) {
        if (!c.roles.every((r) => roles.has(r))) continue;
        for (const h of held.filter((x) => c.roles.includes(x.entitlement.role))) {
          out.push({
            severity: 'high',
            account: h.account,
            entitlement: h.entitlement,
            message: `${username} holds both ${c.roles.join(' and ')} (this is the ${h.entitlement.role} side). ${c.why}`,
          });
        }
      }
    }
    return out;
  },
};
