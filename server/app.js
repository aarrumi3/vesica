import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { loadConfig } from './config.js';
import { openDb, audit } from './db.js';
import {
  HttpError, newId, loadSecret, seal, unseal, hashPassword, verifyPassword, createSession, cookieHeader,
  sessionMiddleware, requireUser, securityHeaders, csrfGuard, rateLimit,
} from './security.js';
import { casesRouter } from './routes/cases.js';
import { socialRouter } from './routes/social.js';
import { PROVIDERS } from './ai.js';
import { CONNECTORS } from './connectors.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function createApp(overrides = {}) {
  const cfg = loadConfig(overrides);
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const db = openDb(cfg.dataDir);
  const secret = loadSecret(cfg);
  const ctx = { cfg, db, secret, sse: new Map() };

  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', 1);
  app.use(securityHeaders);
  app.use(express.json({ limit: '40mb' }));
  app.use(sessionMiddleware(db));
  app.use('/api', csrfGuard);

  /* ---------- session & accounts ---------- */
  const userCount = () => db.prepare('SELECT COUNT(*) n FROM users').get().n;
  app.get('/api/session', (req, res) => {
    const n = userCount();
    res.json({
      user: req.user,
      config: {
        needsSetup: n === 0, allowRegistration: n === 0 || cfg.allowRegistration, repoUrl: cfg.repoUrl, ocr: cfg.ocrEnabled,
        archiveOriginals: cfg.archiveOriginals, respectRobots: cfg.respectRobots,
        providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, { label: v.label, model: v.model, baseUrl: v.baseUrl }])),
        connectors: CONNECTORS,
      },
    });
  });

  const Username = z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_.-]+$/, 'Use letters, numbers, dots, dashes or underscores.');
  const Password = z.string().min(10, 'Use at least 10 characters.').max(200);
  const authLimit = rateLimit('auth', 10, 60_000);

  app.post('/api/auth/register', authLimit, (req, res) => {
    const n = userCount();
    if (n > 0 && !cfg.allowRegistration) throw new HttpError(403, 'Registration is closed on this server. Ask the administrator for an account.');
    const b = z.object({ username: Username, password: Password, displayName: z.string().trim().max(80).optional() }).parse(req.body);
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(b.username)) throw new HttpError(409, 'That username is taken.');
    const id = newId('usr');
    db.prepare('INSERT INTO users(id, username, display_name, pw_hash, is_admin, created) VALUES (?,?,?,?,?,?)')
      .run(id, b.username, b.displayName || b.username, hashPassword(b.password), n === 0 ? 1 : 0, new Date().toISOString());
    audit(db, id, 'user.register', id, { admin: n === 0 });
    const s = createSession(db, id);
    res.setHeader('Set-Cookie', cookieHeader(cfg, s.token, s.expires));
    res.status(201).json({ user: { id, username: b.username, displayName: b.displayName || b.username, isAdmin: n === 0 } });
  });

  app.post('/api/auth/login', authLimit, (req, res) => {
    const b = z.object({ username: z.string().max(64), password: z.string().max(200) }).parse(req.body);
    const u = db.prepare('SELECT * FROM users WHERE username = ?').get(b.username);
    const ok = u ? verifyPassword(b.password, u.pw_hash) : (verifyPassword(b.password, 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), false);
    if (!ok) { audit(db, null, 'user.login_failed', b.username); throw new HttpError(401, 'Username or password is incorrect.'); }
    const s = createSession(db, u.id);
    audit(db, u.id, 'user.login', u.id);
    res.setHeader('Set-Cookie', cookieHeader(cfg, s.token, s.expires));
    res.json({ user: { id: u.id, username: u.username, displayName: u.display_name, isAdmin: !!u.is_admin } });
  });

  app.post('/api/auth/logout', (req, res) => {
    if (req.sessionTokenHash) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionTokenHash);
    res.setHeader('Set-Cookie', cookieHeader(cfg, null));
    res.json({ ok: true });
  });

  app.get('/api/me', (req, res) => {
    const u = requireUser(req);
    const r = db.prepare('SELECT username, display_name, bio, links, created, is_admin FROM users WHERE id = ?').get(u.id);
    res.json({ username: r.username, displayName: r.display_name, bio: r.bio, links: JSON.parse(r.links), created: r.created, isAdmin: !!r.is_admin });
  });
  app.patch('/api/me', (req, res) => {
    const u = requireUser(req);
    const b = z.object({ displayName: z.string().trim().min(1).max(80).optional(), bio: z.string().max(1000).optional(), links: z.array(z.string().url().max(300)).max(6).optional() }).parse(req.body);
    if (b.links && b.links.some((l) => !/^https?:/i.test(l))) throw new HttpError(400, 'Links must start with http or https.');
    const cur = db.prepare('SELECT display_name, bio, links FROM users WHERE id = ?').get(u.id);
    db.prepare('UPDATE users SET display_name = ?, bio = ?, links = ? WHERE id = ?').run(b.displayName ?? cur.display_name, b.bio ?? cur.bio, b.links ? JSON.stringify(b.links) : cur.links, u.id);
    audit(db, u.id, 'user.profile', u.id);
    res.json({ ok: true });
  });
  app.post('/api/me/password', authLimit, (req, res) => {
    const u = requireUser(req);
    const b = z.object({ current: z.string().max(200), next: Password }).parse(req.body);
    const row = db.prepare('SELECT pw_hash FROM users WHERE id = ?').get(u.id);
    if (!verifyPassword(b.current, row.pw_hash)) throw new HttpError(401, 'Your current password is incorrect.');
    db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').run(hashPassword(b.next), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(u.id, req.sessionTokenHash);
    audit(db, u.id, 'user.password', u.id);
    res.json({ ok: true });
  });

  /* ---------- AI provider settings (keys are encrypted at rest and never sent back) ---------- */
  ctx.getAi = (userId) => {
    const r = db.prepare('SELECT ai_config FROM users WHERE id = ?').get(userId);
    if (!r?.ai_config) return null;
    const c = JSON.parse(r.ai_config);
    return { ...c, apiKey: c.sealedKey ? unseal(secret, c.sealedKey) : '' };
  };
  app.get('/api/me/ai', (req, res) => {
    const u = requireUser(req);
    const c = ctx.getAi(u.id);
    res.json(c ? { provider: c.provider, model: c.model, baseUrl: c.baseUrl, configured: true, keyHint: c.apiKey ? '…' + c.apiKey.slice(-4) : 'no key' } : { configured: false });
  });
  app.put('/api/me/ai', (req, res) => {
    const u = requireUser(req);
    const b = z.object({ provider: z.enum(['anthropic', 'openai']), model: z.string().trim().max(120).optional(), baseUrl: z.string().trim().max(300).optional(), apiKey: z.string().trim().max(400).optional() }).parse(req.body);
    if (b.baseUrl) { try { const x = new URL(b.baseUrl); if (!/^https?:$/.test(x.protocol)) throw 0; } catch { throw new HttpError(400, 'The base URL must be a full http or https address.'); } }
    const prev = ctx.getAi(u.id);
    const key = b.apiKey !== undefined && b.apiKey !== '' ? b.apiKey : (prev?.provider === b.provider ? prev.apiKey : '');
    const stored = { provider: b.provider, model: b.model || PROVIDERS[b.provider].model, baseUrl: b.baseUrl || PROVIDERS[b.provider].baseUrl, sealedKey: key ? seal(secret, key) : null };
    db.prepare('UPDATE users SET ai_config = ? WHERE id = ?').run(JSON.stringify(stored), u.id);
    audit(db, u.id, 'ai.configure', u.id, { provider: b.provider, model: stored.model, baseUrl: stored.baseUrl, keyChanged: !!b.apiKey });
    res.json({ ok: true });
  });
  app.delete('/api/me/ai', (req, res) => {
    const u = requireUser(req);
    db.prepare('UPDATE users SET ai_config = NULL WHERE id = ?').run(u.id);
    audit(db, u.id, 'ai.remove', u.id);
    res.json({ ok: true });
  });

  app.use('/api', casesRouter(ctx));
  app.use('/api', socialRouter(ctx));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found.')));

  /* ---------- static app ---------- */
  app.get('/vendor/cytoscape.min.js', (_req, res) => res.sendFile(path.join(ROOT, 'node_modules/cytoscape/dist/cytoscape.min.js'), { maxAge: '7d' }));
  app.use(express.static(path.join(ROOT, 'public'), { index: 'index.html', maxAge: 0 }));
  app.get(/^\/(lab|dev|u|s|case)(\/.*)?$/, (_req, res) => res.sendFile(path.join(ROOT, 'public/index.html')));

  /* ---------- errors ---------- */
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'The request is too large.' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request body is not valid JSON.' });
    if (err?.name === 'MulterError') return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `Each file must be under ${Math.round(cfg.maxUploadBytes / 1048576)} MB.` : err.message });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server. The error has been logged.' });
  });

  return { app, db, cfg, ctx, close: () => { for (const set of ctx.sse.values()) for (const r of set) r.end(); db.close(); } };
}
