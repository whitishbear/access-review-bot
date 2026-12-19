// Settings from the environment (.env) and the policy/ folder.
import { readFileSync } from 'node:fs';

const env = process.env;
const POLICY_DIR = new URL('../policy/', import.meta.url);
const readPolicy = (name) => JSON.parse(readFileSync(new URL(name, POLICY_DIR), 'utf8'));

export function loadConfig(overrides = {}) {
  const publicUrl = (env.REVIEW_PUBLIC_URL || 'http://localhost:3007').replace(/\/$/, '');
  return {
    port: Number(env.PORT || 3007),
    // 127.0.0.1 when run with npm; the Docker image sets 0.0.0.0.
    host: env.HOST || '127.0.0.1',
    publicUrl,
    dbPath: env.REVIEW_DB || 'data/review.db',
    reportsDir: env.REPORTS_DIR || 'reports',
    hrCsv: env.HR_CSV || '../iam-lab/hr/employees.csv',
    sessionSecret: env.SESSION_SECRET || '',

    // Days without a sign-in before access counts as unused.
    dormantDays: Number(env.DORMANT_DAYS ?? 90),
    // Start a campaign by itself every N days while `npm start` runs. 0 = never.
    autoStartEveryDays: Number(env.AUTO_START_EVERY_DAYS ?? 0),
    // The campaign progress page shows everyone's access, so it answers only
    // on localhost unless this is on.
    reportPublic: env.REPORT_PUBLIC === 'on',

    keycloak: {
      issuer: env.KEYCLOAK_ISSUER || '',
      adminUrl: env.KEYCLOAK_ADMIN_URL || '',
      reviewClientId: env.REVIEW_CLIENT_ID || 'access-review',
      reviewClientSecret: env.REVIEW_CLIENT_SECRET || '',
      botClientId: env.BOT_CLIENT_ID || 'access-review-bot',
      botClientSecret: env.BOT_CLIENT_SECRET || '',
    },
    // Optional sources. Left empty, the source is skipped.
    okta: {
      orgUrl: (env.OKTA_ORG_URL || '').replace(/\/$/, ''),
      token: env.OKTA_REVIEW_TOKEN || '',
    },
    entra: {
      tenantId: env.ENTRA_TENANT_ID || '',
      clientId: env.ENTRA_REVIEW_CLIENT_ID || '',
      clientSecret: env.ENTRA_REVIEW_CLIENT_SECRET || '',
    },

    mail: {
      // outbox: write each email to data/outbox/*.eml (no sending).
      // smtp:   send through SMTP_HOST (Brevo's relay in the lab).
      mode: env.MAIL_MODE || 'outbox',
      outboxDir: env.MAIL_OUTBOX || 'data/outbox',
      from: env.MAIL_FROM || 'Northwind access reviews <access-review@gilbertobi.com>',
      host: env.SMTP_HOST || 'smtp-relay.brevo.com',
      port: Number(env.SMTP_PORT || 587),
      user: env.SMTP_USER || '',
      pass: env.SMTP_PASS || '',
    },

    entitlements: readPolicy('entitlements.json'),
    sod: readPolicy('sod.json'),
    campaign: readPolicy('campaign.json'),
    ...overrides,
  };
}
