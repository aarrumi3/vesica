import { HttpError } from './security.js';
import { safeFetch } from './ssrf.js';

/* Free, keyless public-data connectors. Each returns a summary plus the raw response so it can be saved as evidence. */

export const CONNECTORS = {
  rdap: { label: 'Domain registration (RDAP)', input: 'domain', source: 'rdap.org' },
  wayback: { label: 'Internet Archive snapshots', input: 'url', source: 'archive.org' },
  wikidata: { label: 'Wikidata organization lookup', input: 'name', source: 'wikidata.org' },
};

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export async function runConnector(cfg, name, input) {
  const q = String(input || '').trim();
  if (name === 'rdap') {
    if (!DOMAIN_RE.test(q)) throw new HttpError(400, 'Enter a registrable domain such as example.com.', 'input');
    const url = `https://rdap.org/domain/${encodeURIComponent(q.toLowerCase())}`;
    const r = await safeFetch(url, { cfg, accept: 'application/rdap+json, application/json', maxBytes: 2 * 1024 * 1024 });
    if (r.status === 404) return { summary: [`No RDAP record found for ${q}. The TLD may not support RDAP, or the domain is not registered.`], raw: null, sourceUrl: url };
    if (r.status >= 400) throw new HttpError(502, `RDAP lookup failed with HTTP ${r.status}.`, 'connector');
    const j = JSON.parse(r.body.toString('utf8'));
    const ev = Object.fromEntries((j.events || []).map((e) => [e.eventAction, e.eventDate]));
    const ents = (j.entities || []).map((e) => {
      const fn = (e.vcardArray?.[1] || []).find((x) => x[0] === 'fn')?.[3];
      return `${(e.roles || []).join('/')}: ${fn || e.handle || 'redacted'}`;
    });
    const summary = [
      `Domain ${j.ldhName || q} registration data (RDAP via ${new URL(r.finalUrl).host}).`,
      ev.registration ? `Registered on ${ev.registration.slice(0, 10)}.` : 'Registration date not published.',
      ev.expiration ? `Expires on ${ev.expiration.slice(0, 10)}.` : '',
      ev['last changed'] ? `Last changed on ${ev['last changed'].slice(0, 10)}.` : '',
      j.status?.length ? `Status: ${j.status.join(', ')}.` : '',
      (j.nameservers || []).length ? `Name servers: ${(j.nameservers || []).map((n) => n.ldhName).join(', ')}.` : '',
      ...ents.map((e) => `Contact ${e}.`),
      'Registrant details are often redacted for privacy. Absence of a name is not evidence of concealment.',
    ].filter(Boolean);
    return { summary, raw: j, sourceUrl: r.finalUrl };
  }
  if (name === 'wayback') {
    let u; try { u = new URL(q); } catch { throw new HttpError(400, 'Enter a full URL including https://.', 'input'); }
    const url = `https://archive.org/wayback/available?url=${encodeURIComponent(u.href)}`;
    const cdx = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(u.href)}&output=json&limit=12&fl=timestamp,statuscode,digest&collapse=digest`;
    const [a, c] = await Promise.all([
      safeFetch(url, { cfg, accept: 'application/json', maxBytes: 1024 * 1024 }),
      safeFetch(cdx, { cfg, accept: 'application/json', maxBytes: 1024 * 1024 }).catch(() => null),
    ]);
    const j = JSON.parse(a.body.toString('utf8') || '{}');
    const snap = j.archived_snapshots?.closest;
    let rows = [];
    try { rows = c && c.status < 400 ? JSON.parse(c.body.toString('utf8') || '[]').slice(1) : []; } catch { rows = []; }
    const fmt = (ts) => `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)} ${ts.slice(8, 10)}:${ts.slice(10, 12)}`;
    const summary = [
      snap ? `Closest Internet Archive capture of ${u.href}: ${fmt(snap.timestamp)} UTC (HTTP ${snap.status}). ${snap.url}` : `No Internet Archive capture found for ${u.href}.`,
      rows.length ? `Distinct captures (by content digest): ${rows.map((r) => `${fmt(r[0])} (HTTP ${r[1]})`).join('; ')}.` : '',
      'A change in content digest between captures means the page content changed.',
    ].filter(Boolean);
    return { summary, raw: { closest: snap || null, captures: rows }, sourceUrl: url };
  }
  if (name === 'wikidata') {
    if (q.length < 2 || q.length > 120) throw new HttpError(400, 'Enter an organization name.', 'input');
    const url = `https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&language=en&type=item&limit=7&search=${encodeURIComponent(q)}`;
    const r = await safeFetch(url, { cfg, accept: 'application/json', maxBytes: 1024 * 1024 });
    const j = JSON.parse(r.body.toString('utf8') || '{}');
    const hits = (j.search || []).map((h) => `${h.label} (${h.id})${h.description ? `: ${h.description}` : ''}. https://www.wikidata.org/wiki/${h.id}`);
    return { summary: hits.length ? [`Wikidata items matching "${q}". A matching name is not proof of identity.`, ...hits] : [`No Wikidata items match "${q}".`], raw: j.search || [], sourceUrl: url };
  }
  throw new HttpError(404, 'Unknown connector.', 'connector');
}
