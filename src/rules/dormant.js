// Access nobody uses. Keycloak: last LOGIN event (the bot's own evidence,
// because Entra ID Free has no signInActivity). Okta: the user's lastLogin.
// "Never signed in" only counts once the evidence covers DORMANT_DAYS, so a
// fresh lab doesn't call everybody dormant (privileged accounts get a low
// "not seen yet" note meanwhile).
export default {
  id: 'dormant',
  title: 'No sign-in for a long time',
  check(ctx) {
    const out = [];
    const limit = ctx.cfg.dormantDays;
    for (const a of ctx.accounts) {
      const p = ctx.personOf(a);
      if (!p || p.status === 'leaver' || !a.enabled || !a.lastLoginKnown) continue;
      if (a.createdAt && ctx.daysSince(a.createdAt) < limit) continue; // new joiner
      const privileged = ctx.entitlementsOf(a).some((e) => ctx.isPrivileged(e));
      const severity = privileged ? 'high' : 'medium';
      if (a.lastLogin) {
        const days = Math.floor(ctx.daysSince(a.lastLogin));
        if (days >= limit) out.push({ severity, account: a, message: `Last signed in to ${a.source} ${days} days ago (limit ${limit}).` });
        continue;
      }
      const since = a.source === 'keycloak' ? ctx.snapshot.evidence.keycloak?.since : a.createdAt;
      if (!since) continue;
      const window = Math.floor(ctx.daysSince(since));
      if (window >= limit) {
        out.push({ severity, account: a, message: `No sign-in to ${a.source} in the ${window} days the bot has evidence for (limit ${limit}).` });
      } else if (privileged) {
        out.push({ severity: 'low', account: a, message: `No sign-in to ${a.source} yet, but the evidence only covers ${window} of ${limit} days.` });
      }
    }
    return out;
  },
};
