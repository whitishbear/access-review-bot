// Access HR doesn't explain: a role someone granted by hand in the admin
// console, or a group from an old department. Terraform won't remove it
// (it only manages what HR lists), so only a review catches it.
import { describeGrant } from './context.js';

export default {
  id: 'not-in-hr',
  title: 'Access that HR does not explain',
  check(ctx) {
    const out = [];
    for (const a of ctx.accounts) {
      const p = ctx.personOf(a);
      if (!p || p.status === 'leaver') continue; // leaver-with-access covers leavers
      for (const e of ctx.entitlementsOf(a)) {
        if (ctx.isBirthright(e, p) || ctx.explainedByHr(e, p)) continue;
        const where = e.app ? ` on ${e.app}` : '';
        const message = e.kind === 'group'
          ? `In group ${e.name}${where}, but HR puts ${p.username} in ${ctx.deptName(p.dept)}.`
          : `Holds ${e.name}${where} in ${e.source}, but HR lists ${p.roles.length ? p.roles.join(', ') : 'no extra roles'}.`;
        out.push({
          severity: ctx.isPrivileged(e) ? 'high' : 'medium',
          account: a,
          entitlement: e,
          message: message + describeGrant(e.grantedBy),
        });
      }
    }
    return out;
  },
};
