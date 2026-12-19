// An enabled account that HR doesn't know: a test account left behind, a
// contractor nobody offboarded, or someone who made themselves an account.
export default {
  id: 'orphan-account',
  title: 'Account with no person in HR',
  check(ctx) {
    const out = [];
    for (const a of ctx.accounts) {
      if (!a.enabled || ctx.personOf(a)) continue;
      const privileged = ctx.entitlementsOf(a).filter((e) => ctx.isPrivileged(e)).map((e) => e.name);
      out.push({
        severity: privileged.length ? 'critical' : 'high',
        account: a,
        message: `${a.username} in ${a.source} matches nobody in the HR feed.${privileged.length ? ` Holds ${privileged.join(', ')}.` : ''}`,
      });
    }
    return out;
  },
};
