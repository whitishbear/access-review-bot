// Runs every rule (one file each) on a snapshot.
import { ruleContext } from './context.js';
import orphanAccount from './orphan-account.js';
import leaverWithAccess from './leaver-with-access.js';
import notInHr from './not-in-hr.js';
import sodConflict from './sod-conflict.js';
import dormant from './dormant.js';
import mover from './mover.js';

export const RULES = [leaverWithAccess, orphanAccount, notInHr, sodConflict, dormant, mover];

/** Findings: { rule, title, severity, source, accountId, username, entitlementKey|null, message } */
export function runRules(snapshot, cfg, opts = {}) {
  const ctx = ruleContext(snapshot, cfg, opts);
  const findings = [];
  for (const rule of RULES) {
    for (const f of rule.check(ctx)) {
      findings.push({
        rule: rule.id,
        title: rule.title,
        severity: f.severity,
        source: f.account.source,
        accountId: f.account.id,
        username: f.account.username,
        entitlementKey: f.entitlement?.key ?? null,
        message: f.message,
      });
    }
  }
  return { findings, ctx };
}
