// The reviewers' web page (port 3007), plus an hourly tick for reminders,
// escalation and (optionally) starting the next campaign on schedule.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import session from 'express-session';
import { loadConfig } from '../config.js';
import { openDb } from '../db.js';
import { mailer } from '../mail.js';
import { decide, DecisionError, needsComment } from '../campaign/decide.js';
import { remind } from '../campaign/remind.js';
import { startCampaign } from '../campaign/start.js';
import { createAuth } from './auth.js';
import { campaignsPage, historyPage, reviewPage, signInPage } from './pages.js';

const CSS = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['cf-connecting-ip'];

export function createApp({ cfg, db, send, auth, now = () => new Date() }) {
  if (!cfg.sessionSecret || cfg.sessionSecret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters (scripts/write-env.ps1 makes one).');
  const https = cfg.publicUrl.startsWith('https://');
  const app = express();
  app.disable('x-powered-by');
  if (https) app.set('trust proxy', 1); // behind cloudflared
  app.use((_req, res, next) => {
    res.set({
      'content-security-policy': "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    });
    next();
  });
  app.use(session({
    name: 'review_session',
    secret: cfg.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: https, maxAge: 8 * 3600 * 1000 },
  }));
  app.use(express.urlencoded({ extended: false, limit: '8kb' }));

  app.get('/style.css', (_req, res) => res.type('css').send(CSS));
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.get('/login', auth.login);
  app.get('/callback', auth.callback);
  app.get('/logout', auth.logout);

  const signedIn = (req, res, next) => (req.session.user ? next() : res.send(signInPage()));
  const csrfToken = (req) => (req.session.csrf ??= randomBytes(24).toString('base64url'));

  app.get('/', signedIn, (req, res) => {
    const items = db.prepare(`SELECT i.* FROM items i JOIN campaigns c ON c.id = i.campaign_id
      WHERE c.status = 'open' AND i.status = 'open' AND i.reviewer = ?
      ORDER BY CASE i.risk WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, i.username`).all(req.session.user.username);
    const flash = req.session.flash;
    delete req.session.flash;
    res.send(reviewPage({
      user: req.session.user, items, csrf: csrfToken(req), flash, now: now(),
      commentFor: (it) => needsComment(cfg, it, 'revoke') || needsComment(cfg, it, 'keep'),
    }));
  });

  app.post('/items/:id', signedIn, async (req, res) => {
    if (!req.body.csrf || req.body.csrf !== req.session.csrf) return res.status(403).send('Form expired. Go back and reload the page.');
    try {
      const r = await decide(db, cfg, send, {
        itemId: Number(req.params.id), reviewer: req.session.user.username,
        decision: req.body.decision, comment: req.body.comment, now: now(),
      });
      req.session.flash = { text: r.status === 'stage-2' ? `Kept. It goes to ${r.nextReviewer}, the role owner, for a second check.` : `Saved: ${r.status}.` };
    } catch (err) {
      if (!(err instanceof DecisionError)) throw err;
      req.session.flash = { text: err.message, error: true };
    }
    res.redirect(303, '/');
  });

  app.get('/history', signedIn, (req, res) => {
    const rows = db.prepare("SELECT seq, at, data FROM audit WHERE action = 'item.decided' AND actor = ? ORDER BY seq DESC LIMIT 200").all(req.session.user.username)
      .map((a) => {
        const d = JSON.parse(a.data);
        const it = db.prepare('SELECT campaign_id, username, entitlement, source FROM items WHERE id = ?').get(d.item);
        return { campaign: it.campaign_id, username: it.username, entitlement: it.entitlement, source: it.source, decision: d.decision, stage: d.stage, at: a.at, comment: d.comment };
      });
    res.send(historyPage({ user: req.session.user, rows }));
  });

  app.get('/campaigns', (req, res) => {
    if (!cfg.reportPublic && !isLocal(req)) return res.status(404).send('Not found');
    const campaigns = db.prepare('SELECT * FROM campaigns ORDER BY started_at DESC').all().map((c) => ({
      ...c,
      reviewers: db.prepare(`SELECT reviewer, SUM(status='open') AS open, SUM(status='kept') AS kept, SUM(status='revoked') AS revoked,
        SUM(status='no-response') AS noresp FROM items WHERE campaign_id = ? GROUP BY reviewer ORDER BY reviewer`).all(c.id),
    }));
    res.send(campaignsPage({ campaigns }));
  });

  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).send('Something went wrong. Check the server log.');
  });
  return app;
}

/** Hourly: reminders and escalation; and a new campaign when one is due. */
export async function tick({ cfg, db, send, now = new Date() }) {
  const r = await remind(db, cfg, send, { now });
  if (cfg.autoStartEveryDays > 0 && !db.prepare("SELECT 1 FROM campaigns WHERE status = 'open'").get()) {
    const last = db.prepare('SELECT MAX(started_at) AS t FROM campaigns').get().t;
    if (!last || (now - new Date(last)) / 86_400_000 >= cfg.autoStartEveryDays) {
      const c = await startCampaign(db, cfg, send, { now, name: `Scheduled access review ${now.toISOString().slice(0, 10)}` });
      console.log(`Started scheduled campaign ${c.id} (${c.items} items).`);
    }
  }
  if (r.reminded.length || r.escalated.length) console.log(`Tick: ${r.reminded.length} reminder(s), ${r.escalated.length} escalation(s).`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('server.js')) {
  const cfg = loadConfig();
  const db = openDb(cfg.dbPath);
  const send = mailer(cfg);
  const auth = await createAuth(cfg);
  const app = createApp({ cfg, db, send, auth });
  app.listen(cfg.port, cfg.host, () => console.log(`Access review on ${cfg.publicUrl} (listening on ${cfg.host}:${cfg.port})`));
  const run = () => tick({ cfg, db, send }).catch((err) => console.error('Tick failed:', err.message));
  run();
  setInterval(run, 3600_000).unref?.();
}
