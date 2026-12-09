import fs from 'node:fs';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { Readability } from '@mozilla/readability';
import exifr from 'exifr';
import { HttpError, newId, sha256 } from './security.js';
import { safeFetch, checkRobots } from './ssrf.js';

/* ---------- type detection by magic bytes, never by the declared type alone ---------- */
export function sniff(buf, declared = '', filename = '') {
  const head = buf.subarray(0, 16);
  const hex = head.toString('hex');
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (hex.startsWith('89504e470d0a1a0a')) return 'image/png';
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (head.subarray(0, 6).toString('latin1').startsWith('GIF8')) return 'image/gif';
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (hex.startsWith('49492a00') || hex.startsWith('4d4d002a')) return 'image/tiff';
  // text: must decode as UTF-8 without control junk
  const sample = buf.subarray(0, 4096);
  if (sample.includes(0)) return 'application/octet-stream';
  const ext = path.extname(filename).toLowerCase();
  const d = String(declared).toLowerCase();
  if (/html/.test(d) || ['.html', '.htm'].includes(ext) || /^\s*(<!doctype html|<html)/i.test(sample.toString('utf8'))) return 'text/html';
  if (/json/.test(d) || ext === '.json') return 'application/json';
  if (/csv/.test(d) || ext === '.csv') return 'text/csv';
  if (/xml/.test(d) || ['.xml', '.rss'].includes(ext)) return 'application/xml';
  return 'text/plain';
}

const ALLOWED = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/tiff', 'text/html', 'application/json', 'text/csv', 'text/plain', 'application/xml']);

/* ---------- extractors ---------- */
export function extractHtml(html, baseUrl) {
  const { document } = parseHTML(String(html));
  document.querySelectorAll('script,style,noscript,template,iframe,object,embed').forEach((n) => n.remove());
  const meta = {};
  const pick = (sel, attr = 'content') => document.querySelector(sel)?.getAttribute(attr) || undefined;
  meta.siteName = pick('meta[property="og:site_name"]');
  meta.author = pick('meta[name="author"]');
  meta.lang = document.documentElement?.getAttribute('lang') || undefined;
  meta.canonical = pick('link[rel="canonical"]', 'href');
  const pub = pick('meta[property="article:published_time"]') || pick('meta[name="date"]') || pick('meta[name="pubdate"]') || pick('time[datetime]', 'datetime');
  let title = (document.querySelector('title')?.textContent || pick('meta[property="og:title"]') || '').trim();
  let text = '';
  try {
    const article = new Readability(document, { charThreshold: 200 }).parse();
    if (article && article.textContent && article.textContent.trim().length > 200) {
      text = article.textContent; title = article.title || title; if (article.byline) meta.byline = article.byline;
    }
  } catch { /* fall back to body text */ }
  if (!text) {
    const { document: d2 } = parseHTML(String(html));
    d2.querySelectorAll('script,style,noscript,template,nav,footer,header,aside').forEach((n) => n.remove());
    text = d2.body?.textContent || d2.documentElement?.textContent || '';
  }
  text = text.replace(/[ \t\f\v]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
  Object.keys(meta).forEach((k) => meta[k] === undefined && delete meta[k]);
  return { title: title.slice(0, 300), text, published: normalizeDate(pub), meta, baseUrl };
}

function normalizeDate(s) {
  if (!s) return '';
  const d = new Date(s);
  return isNaN(d) ? '' : d.toISOString().slice(0, 10);
}

let pdfjs;
export async function extractPdf(buf) {
  pdfjs = pdfjs || (await import('pdfjs-dist/legacy/build/pdf.mjs'));
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 }).promise;
  try {
    const pages = Math.min(doc.numPages, 500);
    const out = [];
    for (let i = 1; i <= pages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      let line = '', lastY = null; const lines = [];
      for (const it of tc.items) {
        if (!('str' in it)) continue;
        const y = it.transform ? it.transform[5] : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) { lines.push(line); line = ''; }
        line += it.str + (it.hasEOL ? '\n' : '');
        lastY = y;
      }
      lines.push(line);
      out.push(lines.join('\n').replace(/[ \t]+/g, ' ').trim());
      page.cleanup();
    }
    let info = {};
    try { const m = await doc.getMetadata(); info = m.info || {}; } catch { /* ignore */ }
    const meta = { pages: doc.numPages, pagesExtracted: pages };
    for (const k of ['Title', 'Author', 'Subject', 'Creator', 'Producer', 'CreationDate', 'ModDate']) if (info[k]) meta[k[0].toLowerCase() + k.slice(1)] = String(info[k]);
    const text = out.map((t, i) => `[Page ${i + 1}]\n${t}`).join('\n\n');
    return { title: meta.title || '', text, published: pdfDate(info.CreationDate), meta, scanned: out.join('').trim().length < 20 };
  } finally { await doc.destroy(); }
}
function pdfDate(s) { const m = String(s || '').match(/D:(\d{4})(\d{2})(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : ''; }

export async function extractImage(buf, cfg) {
  let exif = {};
  try { exif = (await exifr.parse(buf, { tiff: true, exif: true, gps: true, iptc: true, xmp: false, mergeOutput: true })) || {}; } catch { exif = {}; }
  const keep = ['Make', 'Model', 'Software', 'DateTimeOriginal', 'CreateDate', 'ModifyDate', 'latitude', 'longitude', 'GPSAltitude', 'ImageWidth', 'ImageHeight', 'ExifImageWidth', 'ExifImageHeight', 'Artist', 'Copyright', 'ImageDescription', 'Orientation', 'LensModel'];
  const meta = {};
  for (const k of keep) if (exif[k] !== undefined) meta[k] = exif[k] instanceof Date ? exif[k].toISOString() : exif[k];
  const lines = ['Image file. Embedded metadata:'];
  Object.entries(meta).forEach(([k, v]) => lines.push(`${k}: ${v}`));
  if (lines.length === 1) lines.push('No EXIF metadata found. It may have been stripped by the platform the image came from.');
  if (meta.latitude !== undefined) lines.push('GPS coordinates are embedded. Treat them as a claim: metadata can be edited.');
  let ocr = '';
  if (cfg.ocrEnabled) {
    try {
      const { createWorker } = await import('tesseract.js');
      const w = await createWorker('eng');
      const r = await w.recognize(buf); ocr = r.data.text.trim(); await w.terminate();
    } catch (e) { lines.push(`OCR failed: ${e.message}`); }
  }
  if (ocr) lines.push('', 'Text recognized in the image (OCR, may contain errors):', ocr);
  const published = (meta.DateTimeOriginal || meta.CreateDate || '').slice(0, 10);
  return { title: '', text: lines.join('\n'), published, meta };
}

/* ---------- blob store (content-addressed) ---------- */
export function storeBlob(db, cfg, { caseId, userId, buf, mime, filename }) {
  const hash = sha256(buf);
  const file = path.join(cfg.dataDir, 'blobs', hash);
  if (!fs.existsSync(file)) fs.writeFileSync(file, buf, { mode: 0o600 });
  const id = newId('blob');
  db.prepare('INSERT INTO blobs(id, case_id, sha256, mime, filename, size, created, created_by) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, caseId, hash, mime, filename || null, buf.length, new Date().toISOString(), userId);
  return { id, hash };
}

/** Turn bytes into an evidence draft. The client assigns the case code (E1, E2…). */
export async function processBytes(db, cfg, { caseId, userId, buf, declaredMime, filename, sourceUrl, fetchMeta }) {
  const mime = sniff(buf, declaredMime, filename);
  if (!ALLOWED.has(mime)) throw new HttpError(415, `${filename || 'This file'} is not a supported type. Use PDF, images, HTML, text, CSV or JSON.`, 'type');
  let r, kind;
  if (mime === 'application/pdf') { r = await extractPdf(buf); kind = 'pdf'; }
  else if (mime.startsWith('image/')) { r = await extractImage(buf, cfg); kind = 'image'; }
  else {
    const txt = buf.toString('utf8');
    if (mime === 'text/html') { r = extractHtml(txt, sourceUrl); kind = sourceUrl ? 'url' : 'text'; }
    else if (mime === 'application/json') { try { JSON.parse(txt); } catch { throw new HttpError(422, `${filename || 'The file'} is not valid JSON.`, 'json'); } r = { title: '', text: txt, meta: {} }; kind = 'json'; }
    else if (mime === 'text/csv') { r = { title: '', text: txt, meta: {} }; kind = 'csv'; }
    else { r = { title: '', text: txt, meta: {} }; kind = 'text'; }
  }
  const content = (r.text || '').slice(0, 5_000_000);
  let blob = null;
  if (cfg.archiveOriginals) blob = storeBlob(db, cfg, { caseId, userId, buf, mime, filename });
  const warnings = [];
  if (r.scanned) warnings.push('This PDF has little or no text layer. It may be scanned. Enable OCR or paste a transcription.');
  if (content.length >= 5_000_000) warnings.push('Text was truncated at 5 million characters.');
  return {
    id: newId('ev'), title: (r.title || filename || sourceUrl || 'Untitled source').slice(0, 300), kind,
    source: sourceUrl || filename || '', published: r.published || '', collected: new Date().toISOString(),
    content, hash: sha256(Buffer.from(content, 'utf8')), originalHash: sha256(buf), size: content.length, originalSize: buf.length,
    mime, blobId: blob ? blob.id : null, meta: { ...(r.meta || {}), ...(fetchMeta || {}) }, warnings,
  };
}

export async function ingestUrl(db, cfg, { caseId, userId, url }) {
  if (cfg.respectRobots && !(await checkRobots(url, cfg))) throw new HttpError(403, "This site's robots.txt asks automated tools not to fetch this page. Open it yourself and paste the text instead.", 'robots');
  const r = await safeFetch(url, { cfg });
  if (r.status >= 400) throw new HttpError(502, `The site answered with HTTP ${r.status}.`, 'http');
  const fetchMeta = { httpStatus: r.status, finalUrl: r.finalUrl, contentType: r.headers['content-type'] || '', lastModified: r.headers['last-modified'] || undefined, server: r.headers.server || undefined, redirects: r.redirects.length ? r.redirects : undefined };
  Object.keys(fetchMeta).forEach((k) => fetchMeta[k] === undefined && delete fetchMeta[k]);
  const name = decodeURIComponent(new URL(r.finalUrl).pathname.split('/').pop() || '');
  return processBytes(db, cfg, { caseId, userId, buf: r.body, declaredMime: r.headers['content-type'], filename: name, sourceUrl: r.finalUrl, fetchMeta });
}
