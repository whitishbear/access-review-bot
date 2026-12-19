// Moved department since the last snapshot of an earlier campaign: the
// classic way people collect access over the years. Their extra access gets
// a closer look.
export default {
  id: 'mover',
  title: 'Changed department since the last review',
  check(ctx) {
    if (!ctx.previous) return [];
    const before = new Map(ctx.previous.hr.map((p) => [p.username, p]));
    const out = [];
    for (const a of ctx.accounts) {
      const p = ctx.personOf(a);
      const was = p && before.get(p.username);
      if (!was || was.dept === p.dept || p.status === 'leaver') continue;
      out.push({
        severity: 'medium',
        account: a,
        message: `Moved from ${ctx.deptName(was.dept)} to ${ctx.deptName(p.dept)} since ${ctx.previous.takenAt.slice(0, 10)}. Check this access still fits the new job.`,
      });
    }
    return out;
  },
};
