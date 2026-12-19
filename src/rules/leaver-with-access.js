// HR says this person left, but the account still signs in or still holds
// access: the leaver step of JML failed or was undone.
export default {
  id: 'leaver-with-access',
  title: 'Leaver who still has access',
  check(ctx) {
    const out = [];
    for (const a of ctx.accounts) {
      const p = ctx.personOf(a);
      if (!p || p.status !== 'leaver') continue;
      const ents = ctx.entitlementsOf(a);
      if (!a.enabled && ents.length === 0) continue;
      const what = [a.enabled ? 'the account is still enabled' : null, ents.length ? `it still holds ${ents.map((e) => e.name).join(', ')}` : null];
      out.push({
        severity: 'critical',
        account: a,
        message: `HR lists ${p.username} as a leaver, but in ${a.source} ${what.filter(Boolean).join(' and ')}.`,
      });
    }
    return out;
  },
};
