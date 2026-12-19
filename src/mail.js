// Email to reviewers. MAIL_MODE=outbox (default) writes each message to
// data/outbox/ as an .eml file you can open; MAIL_MODE=smtp sends it through
// Brevo's relay. Northwind addresses are @gilbertobi.com, which Cloudflare
// Email Routing forwards to your own inbox.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import nodemailer from 'nodemailer';

export function mailer(cfg) {
  const m = cfg.mail;
  const transport = m.mode === 'smtp'
    ? nodemailer.createTransport({ host: m.host, port: m.port, secure: false, requireTLS: true, auth: { user: m.user, pass: m.pass } })
    : nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  let n = 0;
  return async function send({ to, subject, text }) {
    const info = await transport.sendMail({ from: m.from, to, subject, text });
    if (m.mode !== 'smtp') {
      mkdirSync(m.outboxDir, { recursive: true });
      const file = join(m.outboxDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${++n}-${to.split('@')[0]}.eml`);
      writeFileSync(file, info.message);
      return { file };
    }
    return { messageId: info.messageId };
  };
}

export const addressOf = (cfg, username) => `${username}@${cfg.campaign.scopeDomain}`;
