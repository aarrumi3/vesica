import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { audit } from '../db.js';
import { HttpError, newId, requireUser, rateLimit } from '../security.js';
import { access } from './cases.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Remove private working state before a case is published. */
export function publicSnapshot(doc, { includeTasks = false } = {}) {
  const s = JSON.parse(JSON.stringify(doc));
  delete s.log; delete s.dismissed;
  if (!includeTasks) s.tasks = [];
  s.evidence = (s.evidence || []).map((e) => { const x = { ...e }; delete x.blobId; return x; });
  return s;
}

export function socialRouter(ctx) {
  const { db, cfg } = ctx;
  const r = express.Router();
  const postLimit = rateLimit('post', 30, 60_000);
  const user = (id) => db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(id);

  /* ---------- public investigation lab ---------- */
  r.post('/cases/:id/publish', (req, res) => {
    const u = requireUser(req);
    const { row } = access(db, req.params.id, u, 'owner');
    const b = z.object({
      title: z.string().trim().min(3).max(200), summary: z.string().max(2000).default(''),
      consent: z.object({ material: z.literal(true), snapshot: z.literal(true) }, { errorMap: () => ({ message: 'Confirm both statements before publishing.' }) }),
      includeTasks: z.boolean().default(false),
    }).parse(req.body);
    const snap = publicSnapshot(JSON.parse(row.doc), { includeTasks: b.includeTasks });
    const now = new Date().toISOString();
    const existing = db.prepare('SELECT id FROM challenges WHERE case_id = ?').get(row.id);
    const id = existing?.id || newId('lab');
    if (existing) db.prepare('UPDATE challenges SET title = ?, summary = ?, snapshot = ?, updated = ? WHERE id = ?').run(b.title, b.summary, JSON.stringify(snap), now, id);
    else db.prepare('INSERT INTO challenges(id, case_id, owner_id, title, summary, snapshot, published, updated) VALUES (?,?,?,?,?,?,?,?)').run(id, row.id, u.id, b.title, b.summary, JSON.stringify(snap), now, now);
    audit(db, u.id, existing ? 'lab.republish' : 'lab.publish', row.id, { challenge: id, consent: b.consent });
    res.json({ id });
  });
  r.get('/cases/:id/publish', (req, res) => {
    const u = requireUser(req);
    const { row } = access(db, req.params.id, u);
    const c = db.prepare('SELECT id, title, summary, published, updated FROM challenges WHERE case_id = ?').get(row.id);
    res.json(c || null);
  });
  r.delete('/cases/:id/publish', (req, res) => {
    const u = requireUser(req);
    const { row } = access(db, req.params.id, u, 'owner');
    const c = db.prepare('SELECT id FROM challenges WHERE case_id = ?').get(row.id);
    if (c) { db.prepare('DELETE FROM challenges WHERE id = ?').run(c.id); db.prepare('DELETE FROM comments WHERE scope = ?').run('challenge:' + c.id); }
    audit(db, u.id, 'lab.unpublish', row.id);
    res.json({ ok: true });
  });
  r.get('/challenges', (_req, res) => {
    const rows = db.prepare(`SELECT c.id, c.title, c.summary, c.published, c.updated, u.username, u.display_name,
      (SELECT COUNT(*) FROM comments m WHERE m.scope = 'challenge:' || c.id AND m.deleted = 0) comments,
      json_array_length(json_extract(c.snapshot, '$.evidence')) sources
      FROM challenges c JOIN users u ON u.id = c.owner_id ORDER BY c.updated DESC LIMIT 200`).all();
    res.json(rows.map((x) => ({ id: x.id, title: x.title, summary: x.summary, published: x.published, updated: x.updated, author: { username: x.username, displayName: x.display_name }, comments: x.comments, sources: x.sources })));
  });
  r.get('/challenges/:id', (req, res) => {
    const c = db.prepare('SELECT * FROM challenges WHERE id = ?').get(req.params.id);
    if (!c) throw new HttpError(404, 'This challenge is not published.');
    const a = user(c.owner_id);
    res.json({ id: c.id, title: c.title, summary: c.summary, published: c.published, updated: c.updated, author: { username: a.username, displayName: a.display_name }, doc: JSON.parse(c.snapshot), isOwner: req.user?.id === c.owner_id });
  });

  /* ---------- discussions anchored to claims, entities, relationships, hypotheses ---------- */
  const scopeCheck = (req, scope, write) => {
    const m = String(scope).match(/^(case|challenge):([A-Za-z0-9_-]{3,60})$/);
    if (!m) throw new HttpError(400, 'Invalid discussion scope.');
    if (m[1] === 'case') { access(db, m[2], requireUser(req), 'viewer'); return; }
    if (!db.prepare('SELECT 1 FROM challenges WHERE id = ?').get(m[2])) throw new HttpError(404, 'This challenge is not published.');
    if (write) requireUser(req);
  };
  r.get('/comments', (req, res) => {
    const scope = String(req.query.scope || ''); scopeCheck(req, scope, false);
    const anchor = req.query.anchor === undefined ? null : String(req.query.anchor);
    const rows = db.prepare(`SELECT c.*, u.username, u.display_name FROM comments c JOIN users u ON u.id = c.user_id WHERE c.scope = ? ${anchor !== null ? 'AND c.anchor = ?' : ''} ORDER BY c.created`).all(...(anchor !== null ? [scope, anchor] : [scope]));
    res.json(rows.map((x) => ({ id: x.id, anchor: x.anchor, parentId: x.parent_id, body: x.deleted ? '' : x.body, deleted: !!x.deleted, created: x.created, author: { username: x.username, displayName: x.display_name }, mine: req.user?.id === x.user_id })));
  });
  r.get('/comments/counts', (req, res) => {
    const scope = String(req.query.scope || ''); scopeCheck(req, scope, false);
    const rows = db.prepare('SELECT anchor, COUNT(*) n FROM comments WHERE scope = ? AND deleted = 0 GROUP BY anchor').all(scope);
    res.json(Object.fromEntries(rows.map((x) => [x.anchor, x.n])));
  });
  r.post('/comments', postLimit, (req, res) => {
    const u = requireUser(req);
    const b = z.object({ scope: z.string().max(80), anchor: z.string().max(300).default(''), body: z.string().trim().min(1).max(5000), parentId: z.string().max(40).optional() }).parse(req.body);
    scopeCheck(req, b.scope, true);
    if (b.parentId && !db.prepare('SELECT 1 FROM comments WHERE id = ? AND scope = ?').get(b.parentId, b.scope)) throw new HttpError(400, 'The comment you replied to no longer exists.');
    const id = newId('cm');
    db.prepare('INSERT INTO comments(id, scope, anchor, parent_id, user_id, body, created) VALUES (?,?,?,?,?,?,?)').run(id, b.scope, b.anchor, b.parentId || null, u.id, b.body, new Date().toISOString());
    if (b.scope.startsWith('case:')) ctx.broadcast?.(b.scope.slice(5), { type: 'comment', anchor: b.anchor, by: u.username });
    res.status(201).json({ id });
  });
  r.delete('/comments/:id', (req, res) => {
    const u = requireUser(req);
    const c = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
    if (!c) throw new HttpError(404, 'Comment not found.');
    if (c.user_id !== u.id && !u.isAdmin) throw new HttpError(403, 'You can only delete your own comments.');
    db.prepare('UPDATE comments SET deleted = 1 WHERE id = ?').run(c.id);
    audit(db, u.id, 'comment.delete', c.id);
    res.json({ ok: true });
  });

  /* ---------- contributor profiles ---------- */
  r.get('/users/:username', (req, res) => {
    const x = db.prepare('SELECT id, username, display_name, bio, links, created FROM users WHERE username = ?').get(req.params.username);
    if (!x) throw new HttpError(404, 'No such contributor.');
    const challenges = db.prepare('SELECT id, title, summary, published FROM challenges WHERE owner_id = ? ORDER BY published DESC').all(x.id);
    const comments = db.prepare("SELECT COUNT(*) n FROM comments WHERE user_id = ? AND deleted = 0 AND scope LIKE 'challenge:%'").get(x.id).n;
    res.json({ username: x.username, displayName: x.display_name, bio: x.bio, links: JSON.parse(x.links), joined: x.created, challenges, labComments: comments });
  });

  /* ---------- end-to-end encrypted share links (the server stores ciphertext only) ---------- */
  r.post('/shares', rateLimit('share', 20, 60_000), (req, res) => {
    const u = requireUser(req);
    const b = z.object({ ciphertext: z.string().max(60_000_000), iv: z.string().max(64), salt: z.string().max(64).optional(), days: z.number().int().min(1).max(90).default(14) }).parse(req.body);
    const id = newId('shr');
    const now = new Date();
    db.prepare('INSERT INTO shares(id, ciphertext, iv, salt, created, expires, created_by) VALUES (?,?,?,?,?,?,?)').run(id, b.ciphertext, b.iv, b.salt || null, now.toISOString(), new Date(now.getTime() + b.days * 864e5).toISOString(), u.id);
    audit(db, u.id, 'share.create', id, { days: b.days, bytes: b.ciphertext.length });
    res.status(201).json({ id, expires: new Date(now.getTime() + b.days * 864e5).toISOString() });
  });
  r.get('/shares/:id', (req, res) => {
    db.prepare('DELETE FROM shares WHERE expires < ?').run(new Date().toISOString());
    const s = db.prepare('SELECT * FROM shares WHERE id = ?').get(req.params.id);
    if (!s) throw new HttpError(404, 'This share link has expired or never existed.');
    res.json({ ciphertext: s.ciphertext, iv: s.iv, salt: s.salt, created: s.created, expires: s.expires });
  });
  r.delete('/shares/:id', (req, res) => {
    const u = requireUser(req);
    const s = db.prepare('SELECT created_by FROM shares WHERE id = ?').get(req.params.id);
    if (!s) throw new HttpError(404, 'Share not found.');
    if (s.created_by !== u.id && !u.isAdmin) throw new HttpError(403, 'Only the creator can revoke this link.');
    db.prepare('DELETE FROM shares WHERE id = ?').run(req.params.id);
    audit(db, u.id, 'share.revoke', req.params.id);
    res.json({ ok: true });
  });

  /* ---------- feedback and feature requests ---------- */
  const TYPES = ['Bug', 'Missing feature', 'Feature request', 'Reasoning error', 'Usability problem', 'Workflow suggestion'];
  r.post('/feedback', rateLimit('feedback', 6, 60_000), (req, res) => {
    const b = z.object({ type: z.enum(TYPES), body: z.string().trim().min(5).max(5000), public: z.boolean().default(false) }).parse(req.body);
    const id = newId('fb');
    db.prepare('INSERT INTO feedback(id, type, body, public, user_id, created) VALUES (?,?,?,?,?,?)').run(id, b.type, b.body, b.public ? 1 : 0, req.user?.id || null, new Date().toISOString());
    res.status(201).json({ id });
  });
  r.get('/feedback/public', (req, res) => {
    const rows = db.prepare(`SELECT f.id, f.type, f.body, f.created, f.status, (SELECT COUNT(*) FROM feedback_votes v WHERE v.feedback_id = f.id) votes,
      ${req.user ? '(SELECT COUNT(*) FROM feedback_votes v WHERE v.feedback_id = f.id AND v.user_id = ?)' : '0'} mine
      FROM feedback f WHERE f.public = 1 AND f.status != 'hidden' ORDER BY votes DESC, f.created DESC LIMIT 100`).all(...(req.user ? [req.user.id] : []));
    res.json(rows.map((x) => ({ ...x, mine: !!x.mine })));
  });
  r.post('/feedback/:id/vote', postLimit, (req, res) => {
    const u = requireUser(req);
    const f = db.prepare('SELECT id FROM feedback WHERE id = ? AND public = 1').get(req.params.id);
    if (!f) throw new HttpError(404, 'Request not found.');
    const had = db.prepare('SELECT 1 FROM feedback_votes WHERE feedback_id = ? AND user_id = ?').get(f.id, u.id);
    if (had) db.prepare('DELETE FROM feedback_votes WHERE feedback_id = ? AND user_id = ?').run(f.id, u.id);
    else db.prepare('INSERT INTO feedback_votes(feedback_id, user_id) VALUES (?,?)').run(f.id, u.id);
    res.json({ voted: !had });
  });

  /* ---------- administration ---------- */
  const admin = (req) => { const u = requireUser(req); if (!u.isAdmin) throw new HttpError(403, 'Administrators only.'); return u; };
  r.get('/admin/feedback', (req, res) => {
    admin(req);
    res.json(db.prepare('SELECT f.*, u.username FROM feedback f LEFT JOIN users u ON u.id = f.user_id ORDER BY f.created DESC LIMIT 500').all());
  });
  r.patch('/admin/feedback/:id', (req, res) => {
    const u = admin(req);
    const b = z.object({ status: z.enum(['new', 'planned', 'in progress', 'done', 'declined', 'hidden']).optional(), public: z.boolean().optional() }).parse(req.body);
    if (b.status) db.prepare('UPDATE feedback SET status = ? WHERE id = ?').run(b.status, req.params.id);
    if (b.public !== undefined) db.prepare('UPDATE feedback SET public = ? WHERE id = ?').run(b.public ? 1 : 0, req.params.id);
    audit(db, u.id, 'feedback.update', req.params.id, b);
    res.json({ ok: true });
  });
  r.get('/admin/audit', (req, res) => {
    admin(req);
    res.json(db.prepare('SELECT a.*, u.username FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 500').all());
  });

  /* ---------- collaborative development space ---------- */
  r.get('/dev', (_req, res) => {
    const read = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { return ''; } };
    res.json({ repoUrl: cfg.repoUrl, roadmap: read('ROADMAP.md'), contributing: read('CONTRIBUTING.md') });
  });

  return r;
}
