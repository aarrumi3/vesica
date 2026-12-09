import path from 'node:path';

const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(String(v)));
const int = (v, d) => (v === undefined || v === '' || isNaN(+v) ? d : +v);

/** Runtime configuration, read from environment variables. See .env.example. */
export function loadConfig(overrides = {}) {
  const env = process.env;
  const cfg = {
    port: int(env.PORT, 3000),
    host: env.HOST || '127.0.0.1',
    dataDir: path.resolve(env.DATA_DIR || './data'),
    publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
    appSecret: env.APP_SECRET || '',
    cookieSecure: bool(env.COOKIE_SECURE, false),
    allowRegistration: bool(env.ALLOW_REGISTRATION, true),
    archiveOriginals: bool(env.ARCHIVE_ORIGINALS, true),
    respectRobots: bool(env.RESPECT_ROBOTS, true),
    fetchTimeoutMs: int(env.FETCH_TIMEOUT_MS, 15000),
    maxFetchBytes: int(env.MAX_FETCH_BYTES, 8 * 1024 * 1024),
    maxUploadBytes: int(env.MAX_UPLOAD_BYTES, 20 * 1024 * 1024),
    aiAllowPrivate: bool(env.AI_ALLOW_PRIVATE_BASEURL, false),
    ocrEnabled: bool(env.OCR_ENABLED, false),
    repoUrl: env.REPO_URL || '',
    userAgent: env.FETCH_USER_AGENT || 'VesicaBot/0.2 (open-source OSINT workspace; respects robots.txt)',
    trustProxy: bool(env.TRUST_PROXY, false),
  };
  return Object.assign(cfg, overrides);
}
