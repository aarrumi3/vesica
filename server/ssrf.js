import dns from 'node:dns/promises';
import net from 'node:net';
import { Agent, fetch as ufetch } from 'undici';
import { HttpError } from './security.js';

/* Addresses a server-side fetch must never reach: loopback, private, link-local (cloud metadata), CGNAT, multicast, reserved. */
const V4_BLOCK = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4], ['255.255.255.255', 32],
];
const v4int = (ip) => ip.split('.').reduce((a, b) => (a << 8) + (+b), 0) >>> 0;
function inV4(ip, [base, bits]) { const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0; return (v4int(ip) & mask) === (v4int(base) & mask); }

export function isBlockedAddress(ip) {
  if (net.isIPv4(ip)) return V4_BLOCK.some((r) => inV4(ip, r));
  if (net.isIPv6(ip)) {
    const a = ip.toLowerCase();
    if (a === '::' || a === '::1') return true;
    const mapped = a.match(/^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/) || a.match(/^::(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedAddress(mapped[1]);
    const mappedHex = a.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) { const n = (parseInt(mappedHex[1], 16) << 16 | parseInt(mappedHex[2], 16)) >>> 0; return isBlockedAddress([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')); }
    const first = parseInt(a.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // multicast
    if (a.startsWith('64:ff9b:')) return true;    // NAT64 can reach IPv4 internals
    if (a.startsWith('2001:db8')) return true;    // documentation
    return false;
  }
  return true;
}

/** Validate a user-supplied URL before any network activity. */
export function checkUrl(raw, { allowPrivate = false, allowedPorts = [80, 443] } = {}) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { throw new HttpError(400, 'That is not a valid URL. Include https://.', 'url'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new HttpError(400, 'Only http and https addresses can be fetched.', 'url');
  if (u.username || u.password) throw new HttpError(400, 'URLs with embedded credentials are not allowed.', 'url');
  const port = u.port ? +u.port : (u.protocol === 'https:' ? 443 : 80);
  if (!allowPrivate && !allowedPorts.includes(port)) throw new HttpError(400, `Port ${port} is not allowed. Use a standard web address.`, 'url');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate) {
    if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.home\.arpa)$/i.test(host)) throw new HttpError(400, 'Local and internal hostnames cannot be fetched.', 'ssrf');
    if (net.isIP(host) && isBlockedAddress(host)) throw new HttpError(400, 'That address is private or reserved and cannot be fetched.', 'ssrf');
    // numeric shorthand like http://2130706433 or 0x7f.1 that WHATWG URL normalizes to dotted IPv4 is caught above
  }
  return u;
}

/** DNS lookup used by the HTTP agent: every resolved address is vetted, and the connection is pinned to it (blocks DNS rebinding). */
export function guardedLookup(allowPrivate) {
  return (hostname, options, cb) => {
    dns.lookup(hostname, { all: true, verbatim: true }).then((addrs) => {
      const bad = addrs.find((a) => !allowPrivate && isBlockedAddress(a.address));
      if (bad || !addrs.length) { const err = new Error(`Refused to connect to ${hostname}: resolves to a private or reserved address`); err.code = 'ESSRF'; return cb(err); }
      if (options && options.all) return cb(null, addrs);
      cb(null, addrs[0].address, addrs[0].family);
    }, cb);
  };
}

const agents = new Map();
function agentFor(allowPrivate) {
  if (!agents.has(allowPrivate)) agents.set(allowPrivate, new Agent({ connect: { lookup: guardedLookup(allowPrivate), timeout: 10000 } }));
  return agents.get(allowPrivate);
}

/**
 * Fetch a URL with SSRF protection, manual redirect validation, a timeout and a byte cap.
 * Returns { finalUrl, status, headers, body: Buffer, redirects: [] }.
 */
export async function safeFetch(raw, { cfg, method = 'GET', headers = {}, body, maxBytes, allowPrivate = false, accept } = {}) {
  let url = checkUrl(raw, { allowPrivate });
  const redirects = [];
  const limit = maxBytes || cfg.maxFetchBytes;
  for (let hop = 0; hop <= 5; hop++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), cfg.fetchTimeoutMs);
    let res;
    try {
      res = await ufetch(url, {
        method, body, redirect: 'manual', signal: ctl.signal, dispatcher: agentFor(allowPrivate),
        headers: { 'user-agent': cfg.userAgent, accept: accept || 'text/html,application/xhtml+xml,application/pdf,text/plain,application/json,image/*;q=0.8,*/*;q=0.5', ...headers },
      });
    } catch (e) {
      clearTimeout(timer);
      const cause = e.cause || e;
      if (cause.code === 'ESSRF') throw new HttpError(400, 'That address resolves to a private or reserved network and cannot be fetched.', 'ssrf');
      if (e.name === 'AbortError') throw new HttpError(504, 'The site took too long to respond.', 'timeout');
      throw new HttpError(502, `Could not reach the site (${cause.code || cause.message}).`, 'network');
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      clearTimeout(timer);
      const loc = res.headers.get('location');
      await res.body?.cancel();
      if (!loc) throw new HttpError(502, 'The site sent a redirect without a destination.', 'network');
      const next = new URL(loc, url);
      redirects.push(next.href);
      url = checkUrl(next.href, { allowPrivate });
      if (res.status === 303) { method = 'GET'; body = undefined; }
      continue;
    }
    const declared = +res.headers.get('content-length') || 0;
    if (declared > limit) { clearTimeout(timer); await res.body?.cancel(); throw new HttpError(413, `The resource is larger than the ${Math.round(limit / 1048576)} MB limit.`, 'size'); }
    const chunks = []; let size = 0;
    try {
      for await (const chunk of res.body || []) {
        size += chunk.length;
        if (size > limit) { ctl.abort(); throw new HttpError(413, `The resource is larger than the ${Math.round(limit / 1048576)} MB limit.`, 'size'); }
        chunks.push(chunk);
      }
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e.name === 'AbortError') throw new HttpError(504, 'The site took too long to respond.', 'timeout');
      throw e;
    } finally { clearTimeout(timer); }
    return { finalUrl: url.href, status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.concat(chunks), redirects };
  }
  throw new HttpError(502, 'Too many redirects.', 'network');
}

/* ---------- robots.txt (respect site wishes) ---------- */
const robotsCache = new Map();
export function robotsAllows(txt, path, ua = 'vesicabot') {
  const groups = []; let cur = null;
  for (const raw of String(txt).split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (k === 'user-agent') { if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); }
    else if ((k === 'allow' || k === 'disallow') && cur) cur.rules.push({ allow: k === 'allow', path: v });
  }
  const g = groups.find((x) => x.agents.some((a) => a !== '*' && ua.toLowerCase().includes(a))) || groups.find((x) => x.agents.includes('*'));
  if (!g) return true;
  let best = null;
  for (const r of g.rules) {
    if (!r.path) continue;
    const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return best ? best.allow : true;
}
export async function checkRobots(url, cfg) {
  const u = new URL(url);
  const key = u.origin;
  let entry = robotsCache.get(key);
  if (!entry || entry.at < Date.now() - 3600e3) {
    let txt = '';
    try { const r = await safeFetch(`${u.origin}/robots.txt`, { cfg, maxBytes: 512 * 1024, accept: 'text/plain' }); if (r.status === 200) txt = r.body.toString('utf8'); }
    catch { txt = ''; }
    entry = { txt, at: Date.now() }; robotsCache.set(key, entry);
  }
  return robotsAllows(entry.txt, u.pathname + u.search);
}
