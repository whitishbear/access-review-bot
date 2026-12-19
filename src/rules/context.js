// What every rule gets: the snapshot plus lookups that are easy to get wrong.
export const SEVERITY = ['none', 'low', 'medium', 'high', 'critical'];
export const maxSeverity = (list) => list.reduce((m, s) => (SEVERITY.indexOf(s) > SEVERITY.indexOf(m) ? s : m), 'none');

export function ruleContext(snapshot, cfg, { now = new Date(), previous = null } = {}) {
  const hr = new Map(snapshot.hr.map((p) => [p.username, p]));
  const pol = cfg.entitlements;
  const accounts = snapshot.accounts.filter((a) => a.inScope);
  const accountKey = (a) => `${a.source}|${a.id}`;
  const entsOf = new Map();
  for (const e of snapshot.entitlements) {
    const k = `${e.source}|${e.accountId}`;
    entsOf.set(k, [...(entsOf.get(k) || []), e]);
  }

  /** Every employee of a department gets this from HR, so nobody reviews it. */
  function isBirthright(e, person) {
    if (e.role && pol.birthrightRoles.includes(e.role)) return true;
    if (e.role === 'access') return true; // plain app assignment in Entra
    if (e.kind === 'group' && person) {
      if (e.source === 'okta') return e.dept === person.dept;
      return e.name === pol.departments[person.dept];
    }
    return false;
  }

  /** HR approved it: a role listed in the person's roles column. */
  const explainedByHr = (e, person) => Boolean(person && e.role && person.roles.includes(e.role));

  /** Unknown roles count as privileged until someone adds them to the policy. */
  const isPrivileged = (e) => e.kind === 'role' && !pol.birthrightRoles.includes(e.role) && e.role !== 'access'
    && (pol.roles[e.role]?.privileged ?? true);

  return {
    snapshot, cfg, now, previous, hr, accounts, accountKey,
    entitlementsOf: (a) => entsOf.get(accountKey(a)) || [],
    personOf: (a) => (a.person ? hr.get(a.person) ?? null : null),
    isBirthright, explainedByHr, isPrivileged,
    deptName: (key) => pol.departments[key] ?? key,
    daysSince: (iso) => (now.getTime() - new Date(iso).getTime()) / 86_400_000,
  };
}

export const describeGrant = (g) => {
  if (!g) return '';
  const who = g.actorUserId ? ` by user ${g.actorUserId.slice(0, 8)}${g.ip ? ` from ${g.ip}` : ''}` : '';
  return ` Granted ${g.at.slice(0, 16).replace('T', ' ')} UTC${who}.`;
};
