import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { audit, tx } from '../db.js';
import { HttpError, requireUser, rateLimit } from '../security.js';
import { ingestUrl, processBytes } from '../ingest.js';
import { aiExtract } from '../ai.js';
import { runConnector, CONNECTORS } from '../connectors.js';

const CaseId = z.string().regex(/^case_[A-Za-z0-9_-]{3,40}$/, 'Invalid case id.');
const Evidence = z.object({ id: z.string().max(60), code: z.string().max(12), title: z.string().max(500), kind: z.string().max(20), content: z.string().nullable() }).passthrough();
const CaseDoc = z.object({
  id: CaseId, title: z.string().max(300), evidence: z.array(Evidence).max(5000),
  tags: z.array(z.string().max(60)).max(50).optional(), status: z.string().max(20).optional(),
}).passthrough();

/** Resolve the caller's role on a case. Non-members get 404 so case ids are not confirmed to outsiders. */
export function access(db, caseId, user, need = 'viewer') {
  const row = db.prepare('SELECT * FROM cases WHERE id = ?').get(caseId);
  if (!row) throw new HttpError(404, 'Case not found.');
  let role = null;
  if (row.owner_id === user.id) role = 'owner';
  else role = db.prepare('SELECT role FROM case_members WHERE case_id = ? AND user_id = ?').get(caseId, user.id)?.role || null;
  if (!role) throw new HttpError(404, 'Case not found.');
  const rank = { viewer: 1, editor: 2, owner: 3 };
  if (rank[role] < rank[need]) throw new HttpError(403, need === 'owner' ? 'Only the case owner can do that.' : 'You have view-only access to this case.');
  return { row, role };
}

export function casesRouter(ctx) {
  const { db, cfg } = ctx;
  const r = express.Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: cfg.maxUploadBytes, files: 25 } });
  const ingestLimit = rateLimit('ingest', 40, 60_000);
  const aiLimit = rateLimit('ai', 12, 60_000);

  const broadcast = (caseId, msg) => {
    const set = ctx.sse.get(caseId); if (!set) return;
    const data = `data: ${JSON.stringify(msg)}\n\n`;
    for (const res of set) res.write(data);
  };
  ctx.broadcast = broadcast;

  const out = (row, role) => ({ doc: JSON.parse(row.doc), version: row.version, role, owner: db.prepare('SELECT username FROM users WHERE id = ?').get(row.owner_id)?.username, updated: row.updated });

  r.get('/cases', (req, res) => {
    const u = requireUser(req);
    const rows = db.prepare(`SELECT c.*, CASE WHEN c.owner_id = ? THEN 'owner' ELSE m.role END role FROM cases c LEFT JOIN case_members m ON m.case_id = c.id AND m.user_id = ?
      WHERE c.owner_id = ? OR m.user_id = ? ORDER BY c.updated DESC`).all(u.id, u.id, u.id, u.id);
    res.json(rows.map((row) => out(row, row.role)));
  });

  r.post('/cases', (req, res) => {
    const u = requireUser(req);
    const doc = CaseDoc.parse(req.body.doc);
    if (db.prepare('SELECT 1 FROM cases WHERE id = ?').get(doc.id)) throw new HttpError(409, 'A case with this id already exists.');
    const now = new Date().toISOString();
    db.prepare('INSERT INTO cases(id, owner_id, title, doc, version, created, updated, updated_by) VALUES (?,?,?,?,1,?,?,?)').run(doc.id, u.id, doc.title, JSON.stringify(doc), now, now, u.id);
    audit(db, u.id, 'case.create', doc.id, { title: doc.title });
    res.status(201).json({ version: 1 });
  });

  r.get('/cases/:id', (req, res) => {
    const u = requireUser(req);
    const { row, role } = access(db, req.params.id, u);
    res.json(out(row, role));
  });

  r.put('/cases/:id', (req, res) => {
    const u = requireUser(req);
    const { row } = access(db, req.params.id, u, 'editor');
    const b = z.object({ doc: CaseDoc, version: z.number().int() }).parse(req.body);
    if (b.doc.id !== row.id) throw new HttpError(400, 'The case id in the body does not match the URL.');
    const now = new Date().toISOString();
    const info = db.prepare('UPDATE cases SET doc = ?, title = ?, version = version + 1, updated = ?, updated_by = ? WHERE id = ? AND version = ?')
      .run(JSON.stringify(b.doc), b.doc.title, now, u.id, row.id, b.version);
    if (info.changes === 0) {
      const cur = db.prepare('SELECT * FROM cases WHERE id = ?').get(row.id);
      const by = db.prepare('SELECT username FROM users WHERE id = ?').get(cur.updated_by)?.username;
      return res.status(409).json({ error: `This case was changed by ${by || 'someone else'} since you loaded it.`, code: 'conflict', current: { doc: JSON.parse(cur.doc), version: cur.version, updatedBy: by } });
    }
    audit(db, u.id, 'case.update', row.id, { version: b.version + 1, evidence: b.doc.evidence.length });
    broadcast(row.id, { type: 'updated', version: b.version + 1, by: u.username });
    res.json({ version: b.version + 1, updated: now });
  });

  r.delete('/cases/:id', (req, res) => {
    const u = requireUser(req);
    const { row } = access(db, req.params.id, u, 'owner');
    const hashes = db.prepare('SELECT DISTINCT sha256 FROM blobs WHERE case_id = ?').all(row.id).map((x) => x.sha256);
    tx(db, () => {
      db.prepare('DELETE FROM cases WHERE id = ?').run(row.id);
      db.prepare('DELETE FROM comments WHERE scope = ?').run('case:' + row.id);
    });
    for (const h of hashes) if (!db.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get(h)) fs.rmSync(path.join(cfg.dataDir, 'blobs', h), { force: true });
    audit(db, u.id, 'case.delete', row.id, { title: row.title });
    broadcast(row.id, { type: 'deleted', by: u.username });
    res.json({ ok: true });
  });

  /* ---------- members ---------- */
  r.get('/cases/:id/members', (req, res) => {
    const u = requireUser(req);
    const { row } = access(db, req.params.id, u);
    const owner = db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(row.owner_id);
    const members = db.prepare('SELECT u.username, u.display_name, m.role, m.added FROM case_members m JOIN users u ON u.id = m.user_id WHERE m.case_id = ? ORDER BY m.added').all(row.id);
    res.json([{ username: owner.username, displayName: owner.display_name, role: 'owner' }, ...members.map((m) => ({ username: m.username, displayName: m.display_name, role: m.role, added: m.added }))]);
  });
  r.post('/cases/:id/members', (req, res) => {
    const u = requireUser(req);
    const { row } = access(db, req.params.id, u, 'owner');
    const b = z.object({ username: z.string().trim().max(64), role: z.enum(['editor', 'viewer']) }).parse(req.body);
    const t = db.prepare('SELECT id, username FROM users WHERE username = ?').get(b.username);
    if (!t) throw new HttpError(404, `No user named "${b.username}" on this server.`);
    if (t.id === row.owner_id) throw new HttpError(400, 'The owner already has full access.');
    db.prepare('INSERT INTO case_members(case_id, user_id, role, added) VALUES (?,?,?,?) ON CONFLICT(case_id, user_id) DO UPDATE SET role = excluded.role').run(row.id, t.id, b.role, new Date().toISOString());
    audit(db, u.id, 'case.member_set', row.id, { user: t.username, role: b.role });
    res.json({ ok: true });
  });
  r.delete('/cases/:id/members/:username', (req, res) => {
    const u = requireUser(req);
    const t = db.prepare('SELECT id FROM users WHERE username = ?').get(req.params.username);
    const leavingSelf = t && t.id === u.id;
    const { row } = access(db, req.params.id, u, leavingSelf ? 'viewer' : 'owner');
    if (t) db.prepare('DELETE FROM case_members WHERE case_id = ? AND user_id = ?').run(row.id, t.id);
    audit(db, u.id, 'case.member_remove', row.id, { user: req.params.username });
    res.json({ ok: true });
  });

  /* ---------- live updates ---------- */
  r.get('/cases/:id/events', (req, res) => {
    const u = requireUser(req);
    const { row } = access(db, req.params.id, u);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(`data: ${JSON.stringify({ type: 'hello', version: row.version })}\n\n`);
    if (!ctx.sse.has(row.id)) ctx.sse.set(row.id, new Set());
    ctx.sse.get(row.id).add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); ctx.sse.get(row.id)?.delete(res); });
  });

  /* ---------- ingestion ---------- */
  r.post('/cases/:id/ingest/url', ingestLimit, async (req, res) => {
    const u = requireUser(req);
    const { row } = access(db, req.params.id, u, 'editor');
    const b = z.object({ url: z.string().max(2000) }).parse(req.body);
    const ev = await ingestUrl(db, cfg, { caseId: row.id, userId: u.id, url: b.url });
    audit(db, u.id, 'ingest.url', row.id, { url: ev.source, hash: ev.originalHash });
    res.json(ev);
  });
  r.post('/cases/:id/ingest/files', ingestLimit, upload.array('files', 25), async (req, res) => {
    const u = requireUser(req);
    const { row } = access(db, req.params.id, u, 'editor');
    if (!req.files?.length) throw new HttpError(400, 'Choose at least one file.');
    const results = [];
    for (const f of req.files) {
      const filename = Buffer.from(f.originalname, 'latin1').toString('utf8').replace(/[\\/\0]/g, '_').slice(0, 200);
      try { results.push({ ok: true, evidence: await processBytes(db, cfg, { caseId: row.id, userId: u.id, buf: f.buffer, declaredMime: f.mimetype, filename }) }); }
      catch (e) { results.push({ ok: false, filename, error: e instanceof HttpError ? e.message : `Could not process ${filename}: ${e.message}` }); }
    }
    audit(db, u.id, 'ingest.files', row.id, { files: results.length, ok: results.filter((x) => x.ok).length });
    res.json(results);
  });
  r.get('/blobs/:id', (req, res) => {
    const u = requireUser(req);
    const b = db.prepare('SELECT * FROM blobs WHERE id = ?').get(req.params.id);
    if (!b) throw new HttpError(404, 'File not found.');
    access(db, b.case_id, u);
    const file = path.join(cfg.dataDir, 'blobs', b.sha256);
    if (!fs.existsSync(file)) throw new HttpError(404, 'The stored original is missing.');
    res.setHeader('Content-Type', b.mime.startsWith('image/') || b.mime === 'application/pdf' ? b.mime : 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${(b.filename || b.sha256).replace(/[^\w.\- ]/g, '_')}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Content-SHA256', b.sha256);
    fs.createReadStream(file).pipe(res);
  });

  /* ---------- AI extraction (bring your own key; never automatic) ---------- */
  r.post('/cases/:id/ai-extract', aiLimit, async (req, res) => {
    const u = requireUser(req);
    const { row } = access(db, req.params.id, u, 'editor');
    const b = z.object({ evidenceId: z.string().max(60) }).parse(req.body);
    const ai = ctx.getAi(u.id);
    if (!ai) throw new HttpError(400, 'Set up an AI provider under Account first.', 'ai_setup');
    if (ai.provider === 'anthropic' && !ai.apiKey) throw new HttpError(400, 'Add an Anthropic API key under Account.', 'ai_setup');
    const ev = JSON.parse(row.doc).evidence.find((e) => e.id === b.evidenceId);
    if (!ev || !ev.content) throw new HttpError(404, 'That source has no text to analyze.');
    const result = await aiExtract(cfg, ai, ai.apiKey, ev.content);
    audit(db, u.id, 'ai.extract', row.id, { evidence: ev.code, provider: result.provider, model: result.model, entities: result.entities.length, relations: result.relations.length, dropped: result.dropped });
    res.json(result);
  });

  /* ---------- public-data connectors ---------- */
  r.get('/connectors', (_req, res) => res.json(CONNECTORS));
  r.post('/connectors/:name', ingestLimit, async (req, res) => {
    const u = requireUser(req);
    const b = z.object({ input: z.string().max(2000) }).parse(req.body);
    const out = await runConnector(cfg, req.params.name, b.input);
    audit(db, u.id, 'connector.run', req.params.name, { input: b.input.slice(0, 200) });
    res.json(out);
  });

  return r;
}
