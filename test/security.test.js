import { describe, it, expect } from 'vitest';
import { isBlockedAddress, checkUrl, guardedLookup, robotsAllows, safeFetch } from '../server/ssrf.js';
import { hashPassword, verifyPassword, seal, unseal } from '../server/security.js';
import { loadConfig } from '../server/config.js';
import crypto from 'node:crypto';

describe('SSRF protection', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.9', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1',
  ])('blocks %s', (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '93.184.216.34'])('allows public %s', (ip) => expect(isBlockedAddress(ip)).toBe(false));

  it.each([
    ['file:///etc/passwd', /http and https/], ['gopher://x', /http and https/], ['http://localhost/', /Local/],
    ['http://127.0.0.1/', /private/], ['http://2130706433/', /private/], ['http://0x7f.1/', /private/], ['http://[::1]/', /private/],
    ['http://169.254.169.254/latest/meta-data', /private/], ['http://user:pw@example.com/', /credentials/], ['http://example.com:6379/', /Port/],
    ['http://metadata.internal/', /Local/], ['not a url', /valid URL/],
  ])('rejects %s', (u, msg) => expect(() => checkUrl(u)).toThrow(msg));

  it('pins DNS results and refuses names that resolve privately', async () => {
    await expect(new Promise((res, rej) => guardedLookup(false)('localhost', {}, (e, a) => (e ? rej(e) : res(a))))).rejects.toMatchObject({ code: 'ESSRF' });
  });

  it('refuses to fetch a loopback service even when it is running', async () => {
    await expect(safeFetch('http://127.0.0.1:9/', { cfg: loadConfig() })).rejects.toThrow(/private|Port/);
  });
});

describe('robots.txt', () => {
  const txt = 'User-agent: *\nDisallow: /private\nAllow: /private/ok\n\nUser-agent: VesicaBot\nDisallow: /no-vesica';
  it('applies the most specific matching group and rule', () => {
    expect(robotsAllows(txt, '/no-vesica', 'VesicaBot/0.2')).toBe(false);
    expect(robotsAllows(txt, '/private/x', 'OtherBot')).toBe(false);
    expect(robotsAllows(txt, '/private/ok', 'OtherBot')).toBe(true);
    expect(robotsAllows('', '/anything')).toBe(true);
  });
});

describe('credentials', () => {
  it('hashes and verifies passwords', () => {
    const h = hashPassword('correct horse battery');
    expect(h).not.toContain('correct');
    expect(verifyPassword('correct horse battery', h)).toBe(true);
    expect(verifyPassword('wrong', h)).toBe(false);
  });
  it('encrypts API keys with authenticated encryption', () => {
    const k = crypto.randomBytes(32);
    const s = seal(k, 'sk-secret-123');
    expect(s).not.toContain('secret');
    expect(unseal(k, s)).toBe('sk-secret-123');
    const tampered = s.slice(0, -4) + (s.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA');
    expect(() => unseal(k, tampered)).toThrow();
  });
});
