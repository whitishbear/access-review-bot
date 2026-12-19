// Takes a snapshot: the HR feed plus every configured identity provider,
// normalised into accounts and entitlements, and stores it.
import { getSetting, setSetting } from './db.js';
import { audit } from './audit.js';
import { readHr } from './hr.js';
import { keycloakConnector } from './connectors/keycloak.js';
import { oktaConnector } from './connectors/okta.js';
import { entraConnector } from './connectors/entra.js';

/** The connectors that have settings in .env. */
export function connectors(cfg) {
  const out = [];
  if (cfg.keycloak.adminUrl && cfg.keycloak.botClientSecret) out.push(keycloakConnector(cfg.keycloak));
  if (cfg.okta.orgUrl && cfg.okta.token) out.push(oktaConnector(cfg.okta));
  if (cfg.entra.tenantId && cfg.entra.clientId && cfg.entra.clientSecret) out.push(entraConnector(cfg.entra));
  return out;
}

export const entitlementKey = (e) => `${e.kind}:${e.name}${e.app ? `@${e.app}` : ''}`;

/** Maps an account to an HR username: Keycloak usernames are HR usernames; Okta
 * and Entra logins are username@domain. Accounts outside the domain (your own
 * Okta or Entra admin, guests) are out of scope. */
export function personOf(account, domain) {
  if (account.source === 'keycloak') return account.username;
  const [local, host] = account.username.toLowerCase().split('@');
  return host === domain.toLowerCase() ? local : null;
}

export async function collect(db, cfg, { now = new Date(), sources = connectors(cfg), actor = 'bot' } = {}) {
  if (sources.length === 0) throw new Error('No identity provider configured. Run scripts/write-env.ps1 (see README).');
  const hr = readHr(cfg.hrCsv);
  const takenAt = now.toISOString();
  const exclusions = cfg.campaign.exclusions || [];

  const accounts = [];
  const entitlements = [];
  const evidence = {};
  const errors = [];
  for (const c of sources) {
    try {
      const got = await c.collect();
      for (const a of got.accounts) {
        const excluded = exclusions.find((x) => x.source === a.source && x.username.toLowerCase() === a.username.toLowerCase());
        const person = personOf(a, cfg.campaign.scopeDomain);
        accounts.push({ ...a, person, inScope: (a.source === 'keycloak' || person !== null) && !excluded, excluded: excluded?.reason ?? null });
      }
      entitlements.push(...got.entitlements.map((e) => ({ ...e, key: entitlementKey(e) })));
      evidence[c.source] = got.evidence;
    } catch (err) {
      errors.push({ source: c.source, error: err.message });
    }
  }
  if (errors.length === sources.length) throw new Error(`Every source failed: ${errors.map((e) => `${e.source}: ${e.error}`).join('; ')}`);

  // The evidence window: since when the bot has seen Keycloak sign-in events.
  // A missing sign-in only means "dormant" once the window is long enough.
  if (evidence.keycloak) {
    if (evidence.keycloak.signInEvents) {
      if (!getSetting(db, 'keycloak.eventsSince')) setSetting(db, 'keycloak.eventsSince', takenAt);
    } else {
      db.prepare("DELETE FROM settings WHERE key = 'keycloak.eventsSince'").run();
    }
    evidence.keycloak.since = getSetting(db, 'keycloak.eventsSince');
  }

  const data = { takenAt, sources: sources.map((s) => s.source), errors, evidence, hr: hr.people, accounts, entitlements };
  const { lastInsertRowid } = db.prepare('INSERT INTO snapshots (taken_at, data) VALUES (?, ?)').run(takenAt, JSON.stringify(data));
  const id = Number(lastInsertRowid);
  audit(db, actor, 'snapshot.taken', {
    snapshot: id, sources: data.sources, errors, accounts: accounts.length, entitlements: entitlements.length,
  }, takenAt);
  return { id, ...data };
}

export function loadSnapshot(db, id) {
  const row = db.prepare('SELECT id, data FROM snapshots WHERE id = ?').get(id);
  return row ? { id: row.id, ...JSON.parse(row.data) } : null;
}
