import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

export const newId = (prefix) => `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;
export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/* ---------- application secret (used to encrypt stored API keys) ---------- */
export function loadSecret(cfg) {
  if (cfg.appSecret) return crypto.scryptSync(cfg.appSecret, 'vesica-app-secret', 32);
  const file = path.join(cfg.dataDir, 'secret.key');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
}
export function seal(key, plaintext) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64')).join('.');
}
export function unseal(key, sealed) {
  const [iv, tag, ct] = sealed.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

/* ---------- passwords ---------- */
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 32, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${h.toString('base64')}`;
}
export function verifyPassword(pw, stored) {
  const [alg, salt, h] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const want = Buffer.from(h, 'base64');
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), want.length, SCRYPT);
  return crypto.timingSafeEqual(want, got);
}

/* ---------- sessions ---------- */
export const SESSION_COOKIE = 'vesica_session';
const SESSION_DAYS = 30;
export function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 864e5);
  db.prepare('INSERT INTO sessions(token_hash, user_id, created, expires) VALUES (?,?,?,?)').run(sha256(token), userId, now.toISOString(), expires.toISOString());
  return { token, expires };
}
export function cookieHeader(cfg, token, expires) {
  const parts = [`${SESSION_COOKIE}=${token || ''}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (cfg.cookieSecure) parts.push('Secure');
  parts.push(token ? `Expires=${expires.toUTCString()}` : 'Max-Age=0');
  return parts.join('; ');
}
function parseCookies(h) {
  const out = {};
  String(h || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
export function sessionMiddleware(db) {
  const find = db.prepare(`SELECT u.id, u.username, u.display_name, u.is_admin, s.expires FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`);
  return (req, _res, next) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    req.user = null;
    if (token) {
      const row = find.get(sha256(token));
      if (row && new Date(row.expires) > new Date()) {
        req.user = { id: row.id, username: row.username, displayName: row.display_name, isAdmin: !!row.is_admin };
        req.sessionTokenHash = sha256(token);
      }
    }
    next();
  };
}
export function requireUser(req) {
  if (!req.user) throw new HttpError(401, 'Sign in to continue.', 'auth');
  return req.user;
}

/* ---------- request hardening ---------- */
export function securityHeaders(_req, res, next) {
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: blob:", "connect-src 'self'",
    "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'",
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  next();
}

/** State-changing API calls must carry a custom header (blocked cross-site without CORS) and a same-origin Origin if present. */
export function csrfGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-vesica') !== '1') return next(new HttpError(403, 'Missing request header. Reload the page and try again.', 'csrf'));
  const origin = req.get('origin');
  if (origin) {
    const host = req.get('x-forwarded-host') || req.get('host');
    try { if (new URL(origin).host !== host) return next(new HttpError(403, 'Cross-origin request refused.', 'csrf')); }
    catch { return next(new HttpError(403, 'Invalid Origin header.', 'csrf')); }
  }
  next();
}

/** Small in-memory fixed-window limiter, per client IP and bucket name. */
export function rateLimit(name, max, windowMs) {
  const hits = new Map();
  return (req, _res, next) => {
    const key = `${name}:${req.ip}`;
    const now = Date.now();
    let e = hits.get(key);
    if (!e || now > e.reset) { e = { n: 0, reset: now + windowMs }; hits.set(key, e); }
    e.n++;
    if (hits.size > 10000) for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
    if (e.n > max) return next(new HttpError(429, `Too many requests. Wait ${Math.ceil((e.reset - now) / 1000)} seconds and try again.`, 'rate'));
    next();
  };
}
