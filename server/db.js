// node:sqlite is loaded through getBuiltinModule so bundlers and test runners that don't know the module leave it alone.
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
import fs from 'node:fs';
import path from 'node:path';

const MIGRATIONS = [
  `CREATE TABLE users(
     id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, display_name TEXT NOT NULL,
     bio TEXT NOT NULL DEFAULT '', links TEXT NOT NULL DEFAULT '[]', pw_hash TEXT NOT NULL,
     is_admin INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, ai_config TEXT);
   CREATE TABLE sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created TEXT NOT NULL, expires TEXT NOT NULL);
   CREATE TABLE cases(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL,
     doc TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, updated TEXT NOT NULL, updated_by TEXT);
   CREATE TABLE case_members(case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     role TEXT NOT NULL CHECK(role IN ('editor','viewer')), added TEXT NOT NULL, PRIMARY KEY(case_id, user_id));
   CREATE TABLE blobs(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE, sha256 TEXT NOT NULL, mime TEXT NOT NULL,
     filename TEXT, size INTEGER NOT NULL, created TEXT NOT NULL, created_by TEXT);
   CREATE TABLE challenges(id TEXT PRIMARY KEY, case_id TEXT UNIQUE, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL,
     summary TEXT NOT NULL DEFAULT '', snapshot TEXT NOT NULL, published TEXT NOT NULL, updated TEXT NOT NULL);
   CREATE TABLE comments(id TEXT PRIMARY KEY, scope TEXT NOT NULL, anchor TEXT NOT NULL DEFAULT '', parent_id TEXT, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     body TEXT NOT NULL, created TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX comments_scope ON comments(scope, anchor);
   CREATE TABLE shares(id TEXT PRIMARY KEY, ciphertext TEXT NOT NULL, iv TEXT NOT NULL, salt TEXT, created TEXT NOT NULL, expires TEXT NOT NULL, created_by TEXT);
   CREATE TABLE feedback(id TEXT PRIMARY KEY, type TEXT NOT NULL, body TEXT NOT NULL, public INTEGER NOT NULL DEFAULT 0, user_id TEXT, created TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new');
   CREATE TABLE feedback_votes(feedback_id TEXT NOT NULL REFERENCES feedback(id) ON DELETE CASCADE, user_id TEXT NOT NULL, PRIMARY KEY(feedback_id, user_id));
   CREATE TABLE audit(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user_id TEXT, action TEXT NOT NULL, target TEXT, detail TEXT);`,
];

export function openDb(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'blobs'), { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'vesica.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const current = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function audit(db, userId, action, target, detail) {
  db.prepare('INSERT INTO audit(at, user_id, action, target, detail) VALUES (?,?,?,?,?)').run(
    new Date().toISOString(), userId || null, action, target || null, detail ? JSON.stringify(detail) : null);
}
