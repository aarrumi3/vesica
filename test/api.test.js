import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import '../public/engine.js';
import { startServer, client, caseDoc, makePdf } from './helpers.js';

const E = globalThis.VesicaEngine;
let srv, alice, bob, anon;

beforeAll(async () => {
  srv = await startServer();
  alice = client(srv.base); bob = client(srv.base); anon = client(srv.base);
  expect((await alice.post('/api/auth/register', { username: 'alice', password: 'alice-password-1', displayName: 'Alice' })).status).toBe(201);
  expect((await bob.post('/api/auth/register', { username: 'bob', password: 'bob-password-12' })).status).toBe(201);
});
afterAll(() => srv.stop());

describe('accounts', () => {
  it('makes the first account the administrator', async () => {
    expect((await alice.get('/api/me')).json.isAdmin).toBe(true);
    expect((await bob.get('/api/me')).json.isAdmin).toBe(false);
  });
  it('rejects wrong passwords and weak passwords', async () => {
    expect((await anon.post('/api/auth/login', { username: 'alice', password: 'nope-nope-nope' })).status).toBe(401);
    expect((await anon.post('/api/auth/register', { username: 'carol', password: 'short' })).status).toBe(400);
  });
  it('requires the anti-CSRF header on writes', async () => {
    const r = await alice.raw('POST', '/api/cases', { body: { doc: caseDoc('case_csrf1') }, headers: { 'x-vesica': '' } });
    expect(r.status).toBe(403);
    const r2 = await alice.raw('POST', '/api/cases', { body: { doc: caseDoc('case_csrf2') }, headers: { origin: 'https://evil.example' } });
    expect(r2.status).toBe(403);
  });
  it('requires sign-in for private data', async () => {
    expect((await anon.get('/api/cases')).status).toBe(401);
  });
});

describe('cases, permissions and concurrency', () => {
  it('keeps cases private by default', async () => {
    expect((await alice.post('/api/cases', { doc: caseDoc('case_alpha', 'Alpha') })).status).toBe(201);
    expect((await bob.get('/api/cases/case_alpha')).status).toBe(404);
    expect((await bob.get('/api/cases')).json).toHaveLength(0);
  });
  it('rejects a stale write with 409 and returns the current version', async () => {
    const d = (await alice.get('/api/cases/case_alpha')).json;
    expect((await alice.put('/api/cases/case_alpha', { doc: { ...d.doc, title: 'Alpha v2' }, version: d.version })).status).toBe(200);
    const stale = await alice.put('/api/cases/case_alpha', { doc: { ...d.doc, title: 'Alpha stale' }, version: d.version });
    expect(stale.status).toBe(409);
    expect(stale.json.current.doc.title).toBe('Alpha v2');
  });
  it('enforces viewer and editor roles', async () => {
    expect((await alice.post('/api/cases/case_alpha/members', { username: 'bob', role: 'viewer' })).status).toBe(200);
    const d = (await bob.get('/api/cases/case_alpha')).json;
    expect(d.role).toBe('viewer');
    expect((await bob.put('/api/cases/case_alpha', { doc: d.doc, version: d.version })).status).toBe(403);
    expect((await bob.del('/api/cases/case_alpha')).status).toBe(403);
    await alice.post('/api/cases/case_alpha/members', { username: 'bob', role: 'editor' });
    expect((await bob.put('/api/cases/case_alpha', { doc: d.doc, version: d.version })).status).toBe(200);
    expect((await bob.post('/api/cases/case_alpha/members', { username: 'alice', role: 'viewer' })).status).toBe(403);
  });
});

describe('ingestion', () => {
  it('processes a bulk upload, rejects unsupported types, and keeps originals', async () => {
    const fd = new FormData();
    fd.append('files', new Blob(['Orion Shipping Ltd is registered at 12 Harbour Road, Valletta. Mara Quint is director of Orion Shipping Ltd.']), 'note.txt');
    fd.append('files', new Blob([makePdf(['Orion Shipping Ltd is registered at 7 Mill Lane, Sliema.'])]), 'filing.pdf');
    fd.append('files', new Blob([Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0, 0, 0, 0])]), 'tool.exe');
    const r = await alice.raw('POST', '/api/cases/case_alpha/ingest/files', { form: fd });
    expect(r.status).toBe(200);
    expect(r.json.map((x) => x.ok)).toEqual([true, true, false]);
    expect(r.json[2].error).toMatch(/not a supported type/);
    const pdf = r.json[1].evidence;
    expect(pdf.kind).toBe('pdf');
    expect(pdf.content).toContain('7 Mill Lane');
    const blob = await alice.raw('GET', `/api/blobs/${pdf.blobId}`, { raw: true });
    expect(blob.status).toBe(200);
    expect(blob.headers.get('x-content-sha256')).toBe(pdf.originalHash);
    expect(blob.headers.get('content-disposition')).toMatch(/attachment/);
    expect((await client(srv.base).get(`/api/blobs/${pdf.blobId}`)).status).toBe(401);
    srv.lastIngest = r.json;
  });
  it('refuses to fetch internal addresses', async () => {
    const r = await alice.post('/api/cases/case_alpha/ingest/url', { url: 'http://169.254.169.254/latest/meta-data/' });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/private|reserved/);
  });
});

describe('acceptance workflow (API + engine)', () => {
  it('imports two documents, extracts entities, verifies a finding, adds a task, and saves', async () => {
    const cur = (await alice.get('/api/cases/case_alpha')).json;
    const doc = cur.doc;
    srv.lastIngest.filter((x) => x.ok).forEach((x, i) => doc.evidence.push({ ...x.evidence, code: 'E' + (i + 1) }));
    const a = E.analyze(doc);
    expect([...a.entities.values()].map((e) => e.name)).toEqual(expect.arrayContaining(['Orion Shipping Ltd', 'Mara Quint']));
    const dir = [...a.edges.values()].find((e) => e.label === 'director of');
    expect(dir.mentions[0].sentence).toContain('Mara Quint is director of Orion Shipping Ltd');
    expect(a.contradictions[0].attr).toBe('registered address');
    doc.edgeStatus[dir.key] = 'verified';
    doc.tasks.push({ id: 't1', text: 'Request Orion filing history', done: false });
    const put = await alice.put('/api/cases/case_alpha', { doc, version: cur.version });
    expect(put.status).toBe(200);
    const back = (await alice.get('/api/cases/case_alpha')).json.doc;
    expect(back.edgeStatus[dir.key]).toBe('verified');
    expect(back.evidence).toHaveLength(2);
  });
});

describe('public lab, discussion and profiles', () => {
  it('requires both consents before publishing', async () => {
    expect((await alice.post('/api/cases/case_alpha/publish', { title: 'Orion', consent: { material: true, snapshot: false } })).status).toBe(400);
  });
  it('publishes a snapshot without private working state', async () => {
    const r = await alice.post('/api/cases/case_alpha/publish', { title: 'Orion registry puzzle', summary: 'Fictional.', consent: { material: true, snapshot: true } });
    expect(r.status).toBe(200);
    const list = await anon.get('/api/challenges');
    expect(list.json[0].title).toBe('Orion registry puzzle');
    const ch = await anon.get('/api/challenges/' + r.json.id);
    expect(ch.json.doc.log).toBeUndefined();
    expect(ch.json.doc.tasks).toEqual([]);
    expect(ch.json.doc.evidence[0].blobId).toBeUndefined();
    srv.challenge = r.json.id;
  });
  it('lets anyone read and signed-in users post anchored comments', async () => {
    const scope = 'challenge:' + srv.challenge;
    expect((await anon.post('/api/comments', { scope, anchor: 'ent:org:orion shipping ltd', body: 'hi' })).status).toBe(401);
    expect((await bob.post('/api/comments', { scope, anchor: 'ent:org:orion shipping ltd', body: 'Which address is current?' })).status).toBe(201);
    const counts = await anon.get('/api/comments/counts?scope=' + encodeURIComponent(scope));
    expect(counts.json['ent:org:orion shipping ltd']).toBe(1);
    const c = await client(srv.base);
    await c.post('/api/auth/register', { username: 'mallory', password: 'mallory-pass-1' });
    expect((await c.get('/api/comments?scope=case:case_alpha')).status).toBe(404);
  });
  it('shows contributor profiles with published work', async () => {
    const p = await anon.get('/api/users/alice');
    expect(p.json.challenges[0].title).toBe('Orion registry puzzle');
    expect(p.json).not.toHaveProperty('pw_hash');
  });
});

describe('encrypted shares, feedback, AI keys', () => {
  it('stores only ciphertext for share links', async () => {
    const r = await alice.post('/api/shares', { ciphertext: 'AAAA', iv: 'BBBB', days: 1 });
    expect(r.status).toBe(201);
    const g = await anon.get('/api/shares/' + r.json.id);
    expect(g.json.ciphertext).toBe('AAAA');
    expect((await bob.del('/api/shares/' + r.json.id)).status).toBe(403);
  });
  it('collects feedback and votes', async () => {
    const f = await anon.post('/api/feedback', { type: 'Feature request', body: 'Add a Companies House connector', public: true });
    expect(f.status).toBe(201);
    expect((await bob.post(`/api/feedback/${f.json.id}/vote`, {})).json.voted).toBe(true);
    expect((await anon.get('/api/feedback/public')).json[0].votes).toBe(1);
    expect((await bob.get('/api/admin/feedback')).status).toBe(403);
    expect((await alice.get('/api/admin/feedback')).json).toHaveLength(1);
  });
  it('never returns stored API keys and encrypts them at rest', async () => {
    expect((await alice.put('/api/me/ai', { provider: 'anthropic', apiKey: 'sk-ant-supersecret-9876' })).status).toBe(200);
    const g = await alice.get('/api/me/ai');
    expect(JSON.stringify(g.json)).not.toContain('supersecret');
    expect(g.json.keyHint).toBe('…9876');
    const row = srv.db.prepare("SELECT ai_config FROM users WHERE username = 'alice'").get();
    expect(row.ai_config).not.toContain('supersecret');
  });
  it('writes an audit trail', async () => {
    const au = (await alice.get('/api/admin/audit')).json.map((x) => x.action);
    expect(au).toEqual(expect.arrayContaining(['user.register', 'case.create', 'case.update', 'ingest.files', 'lab.publish', 'ai.configure', 'case.member_set']));
  });
});
