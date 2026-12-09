import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';

/** Minimal valid one-page PDF with a text layer. */
export function makePdf(lines) {
  const content = 'BT /F1 12 Tf 72 720 Td 14 TL ' + lines.map((l) => `(${l.replace(/[()\\]/g, '\\$&')}) Tj T*`).join(' ') + ' ET';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Title (Fixture report) /Author (Vesica tests) /CreationDate (D:20240314120000Z) >>',
  ];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export async function startServer(overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vesica-test-'));
  const inst = createApp({ dataDir, respectRobots: false, ...overrides });
  const server = await new Promise((res) => { const s = inst.app.listen(0, '127.0.0.1', () => res(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { ...inst, base, dataDir, stop: () => { server.closeAllConnections?.(); server.close(); inst.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

/** Tiny HTTP client that keeps one session cookie, like a browser tab. */
export function client(base) {
  let cookie = '';
  const call = async (method, p, { body, form, headers = {}, raw = false } = {}) => {
    const h = { 'x-vesica': '1', ...headers };
    if (cookie) h.cookie = cookie;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(base + p, { method, headers: h, body: form || (body !== undefined ? JSON.stringify(body) : undefined) });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    if (raw) return res;
    let json = null; try { json = await res.json(); } catch { json = null; }
    return { status: res.status, json };
  };
  return { get: (p, o) => call('GET', p, o), post: (p, b, o = {}) => call('POST', p, { body: b, ...o }), put: (p, b) => call('PUT', p, { body: b }), patch: (p, b) => call('PATCH', p, { body: b }), del: (p) => call('DELETE', p), raw: call };
}

export function caseDoc(id, title = 'Test case', evidence = []) {
  return { id, title, description: '', questions: [], tags: [], status: 'active', archived: false, created: new Date().toISOString(), updated: new Date().toISOString(),
    evidence, rules: [], entityStatus: {}, edgeStatus: {}, manualEdges: [], dateOverrides: {}, contraState: {}, tasks: [], log: [{ t: new Date().toISOString(), msg: 'private note' }], dismissed: [], aiRuns: {},
    reasoning: { mode: 'deductive', deductive: { premises: '', goal: '' }, inductive: {}, abductive: { problems: [], active: null } } };
}
