// Who reviews what.
//   Stage 1: the person's manager (from HR), who knows what the job needs.
//   Stage 2 (privileged roles only, after a "keep"): the role's owner
//            (policy/entitlements.json), who knows what the role can do.
// Nobody reviews their own access, and the two stages are always two
// different people. When the first choice can't review, it goes up the
// management chain, then to the fallback reviewers (policy/campaign.json).

export function managementChain(hr, username) {
  const chain = [];
  const seen = new Set([username]);
  let current = hr.get(username)?.manager;
  while (current && !seen.has(current)) {
    chain.push(current);
    seen.add(current);
    current = hr.get(current)?.manager;
  }
  return chain;
}

function pick(hr, candidates, exclude) {
  for (const c of candidates) {
    const p = hr.get(c.username);
    if (!p || p.status === 'leaver' || exclude.has(c.username)) continue;
    return c;
  }
  return null;
}

const label = (base, i) => (i === 0 ? base : `${base} (${'up '.repeat(i).trim()} the chain)`);

/**
 * @param hr       Map username -> HR row
 * @param item     { username (HR username or null), kind, role }
 * @param stage    1 or 2
 * @param exclude  usernames that must not review (stage 1 reviewer, current reviewer...)
 */
export function routeReviewer(hr, cfg, item, stage, exclude = []) {
  const no = new Set(exclude);
  if (item.person) no.add(item.person);
  const fallback = cfg.campaign.fallbackReviewers.map((u) => ({ username: u, why: 'fallback reviewer' }));
  let candidates;
  if (stage === 1 && item.person && hr.has(item.person)) {
    candidates = managementChain(hr, item.person).map((u, i) => ({ username: u, why: label(`manager of ${item.person}`, i) }));
  } else if (stage === 1) {
    const owner = cfg.campaign.accountReviewer;
    candidates = [owner, ...managementChain(hr, owner)].map((u, i) => ({ username: u, why: label('account owner (no manager in HR)', i) }));
  } else {
    const owner = cfg.entitlements.roles[item.role]?.owner ?? cfg.entitlements.unknownRoleOwner;
    candidates = [owner, ...managementChain(hr, owner)].map((u, i) => ({ username: u, why: label(`owner of ${item.role}`, i) }));
  }
  const chosen = pick(hr, [...candidates, ...fallback], no);
  if (!chosen) throw new Error(`Nobody can review ${item.username} ${item.role ?? item.kind}: add fallback reviewers in policy/campaign.json.`);
  return chosen;
}

/** Escalation: the reviewer didn't answer, so their manager (or a fallback) takes over. */
export function escalationTarget(hr, cfg, item, exclude) {
  const no = new Set(exclude);
  if (item.person) no.add(item.person);
  const candidates = [
    ...managementChain(hr, item.reviewer).map((u) => ({ username: u, why: `escalated: manager of ${item.reviewer}` })),
    ...cfg.campaign.fallbackReviewers.map((u) => ({ username: u, why: 'escalated: fallback reviewer' })),
  ];
  return pick(hr, candidates, no);
}
