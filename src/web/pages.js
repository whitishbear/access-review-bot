// Server-rendered pages: no JavaScript in the browser, so the CSP can be strict.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const day = (iso) => (iso ? iso.slice(0, 10) : '');
const ago = (iso, now) => {
  if (!iso) return null;
  const d = Math.floor((now - new Date(iso)) / 86_400_000);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};

export function layout(title, user, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><link rel="stylesheet" href="/style.css"></head><body>
<header><strong>Northwind access review</strong><nav>${user ? `<span class="muted">${esc(user.name)}</span><a href="/">To review</a><a href="/history">My decisions</a><a href="/logout">Sign out</a>` : ''}</nav></header>
<main>${body}</main></body></html>`;
}

export function signInPage() {
  return layout('Sign in', null, `<h1>Access review</h1>
<p>Managers and role owners: sign in with your Northwind account to check who still needs which access.</p>
<p><a class="button" href="/login">Sign in</a></p>`);
}

const riskTag = (risk) => `<span class="tag risk-${esc(risk)}">${risk === 'none' ? 'no findings' : `${esc(risk)} risk`}</span>`;

function lastSignIn(ev, now) {
  if (!ev.lastLoginKnown) return 'last sign-in unknown (not recorded by this IdP)';
  if (!ev.lastLogin) return 'no sign-in recorded';
  return `last signed in ${ago(ev.lastLogin, now)}${ev.lastLoginClient ? ` (${esc(ev.lastLoginClient)})` : ''}`;
}

export function reviewPage({ user, items, csrf, flash, now, commentFor }) {
  const people = new Map();
  for (const it of items) {
    const ev = JSON.parse(it.evidence);
    const key = ev.person || it.username;
    if (!people.has(key)) people.set(key, { ev, items: [] });
    people.get(key).items.push({ ...it, ev, findings: JSON.parse(it.findings) });
  }
  const sorted = [...people.entries()].sort((a, b) => b[1].items.filter((i) => i.risk !== 'none').length - a[1].items.filter((i) => i.risk !== 'none').length);
  const cards = sorted.map(([who, p]) => {
    const hr = p.ev.hr;
    return `<section class="card"><div class="person"><div><strong>${esc(p.ev.displayName)}</strong> <span class="muted">${esc(who)}</span><br>
<span class="muted">${hr ? `${esc(hr.title)}, ${esc(hr.dept)}${hr.status === 'leaver' ? ', <strong>left the company</strong>' : ''}` : '<strong>Not in the HR feed</strong>'}</span></div>
<div class="muted">${lastSignIn(p.ev, now)}</div></div>
${p.items.map((it) => `<div class="item"><div>
<strong>${it.kind === 'account' ? `The ${esc(it.source)} account itself` : `${esc(it.entitlement)}`}</strong>
<span class="muted">in ${esc(it.source)}${it.kind === 'group' ? ' (group)' : ''}</span>${it.privileged ? ' <span class="tag">privileged</span>' : ''} ${riskTag(it.risk)}
${it.stage === 2 ? `<div class="muted">Second check: you own this role. Kept by ${esc(JSON.parse(it.history).filter((h) => h.decision === 'keep').map((h) => h.reviewer).join(', '))}.</div>` : ''}
${it.findings.length ? `<ul class="findings">${it.findings.map((f) => `<li class="risk-${esc(f.severity)}">${esc(f.message)}</li>`).join('')}</ul>` : '<div class="muted">HR approved this access and nothing looks unusual.</div>'}
<div class="muted">Why you: ${esc(it.reviewer_why)}. Due ${day(it.due_at)}.</div></div>
<form class="decide" method="post" action="/items/${it.id}">
<input type="hidden" name="csrf" value="${esc(csrf)}">
<label><input type="radio" name="decision" value="keep" required> Keep</label>
<label><input type="radio" name="decision" value="revoke"> ${it.kind === 'account' ? 'Disable account' : 'Revoke'}</label>
<textarea name="comment" placeholder="${commentFor(it) ? 'Why? (required for revoke' + (it.risk === 'high' || it.risk === 'critical' ? ' and for keep' : '') + ')' : 'Comment (optional)'}" maxlength="1000"></textarea>
<button type="submit">Save</button></form></div>`).join('')}</section>`;
  }).join('');
  return layout('To review', user, `${flash ? `<p class="flash${flash.error ? ' error' : ''}">${esc(flash.text)}</p>` : ''}
<h1>To review</h1>
<p class="muted">${items.length ? `${items.length} item${items.length === 1 ? '' : 's'}. Keep access the person still needs for their job; revoke the rest. Flagged items first.` : 'Nothing waiting for you. Thank you.'}</p>
${cards}`);
}

export function historyPage({ user, rows }) {
  return layout('My decisions', user, `<h1>My decisions</h1><table><tr><th>Campaign</th><th>Person</th><th>Access</th><th>Decision</th><th>When</th><th>Comment</th></tr>
${rows.map((r) => `<tr><td>${esc(r.campaign)}</td><td>${esc(r.username)}</td><td>${esc(r.entitlement)} <span class="muted">${esc(r.source)}</span></td><td>${esc(r.decision)} (stage ${esc(r.stage)})</td><td>${esc(day(r.at))}</td><td>${esc(r.comment)}</td></tr>`).join('')}</table>`);
}

export function campaignsPage({ campaigns }) {
  return layout('Campaigns', null, `<h1>Campaigns</h1><p class="muted">Everyone's progress. Shown on localhost only unless REPORT_PUBLIC=on.</p>
${campaigns.map((c) => `<section class="card"><strong>${esc(c.name)}</strong> <span class="muted">${esc(c.id)}, ${esc(c.status)}, due ${day(c.due_at)}</span>
<table><tr><th>Reviewer</th><th>Open</th><th>Kept</th><th>Revoked</th><th>No response</th></tr>
${c.reviewers.map((r) => `<tr><td>${esc(r.reviewer)}</td><td>${r.open}</td><td>${r.kept}</td><td>${r.revoked}</td><td>${r.noresp}</td></tr>`).join('')}</table></section>`).join('') || '<p>No campaigns yet: npm run campaign:start</p>'}`);
}
