'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeFixtureDb } = require('./helpers/fixture-db');

const repo = path.join(__dirname, '..');
const safeDb = path.join(repo, 'scripts', 'safe-db.sh');
const base = { COURRIER_SKIP_QUIT: '1', COURRIER_NO_RELAUNCH: '1', COURRIER_LOCK_TIMEOUT: '2' };

function runEnv(extra) {
  return Object.assign({}, process.env, base, extra);
}
function freshBackupDir() {
  // NB: prefix must not contain the substring "lock" — several assertions grep
  // the script output for /lock/i and the backup path is echoed in it.
  return fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-mutex-bk-'));
}
function lockDirFor(dbPath) {
  return path.join(path.dirname(dbPath), '.courrier-db.lock');
}

// The 03:00 reindex and 03:15 evict jobs coalesce to the SAME instant when the
// Mac wakes from overnight sleep — without a mutex they'd write the DB (and
// relaunch Mailspring) on top of each other.

test('a lock held by a live process makes the script abort, not proceed', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir();
  const lockDir = lockDirFor(dbPath);

  const holder = spawn('sleep', ['30']); // a live PID to own the lock
  try {
    fs.mkdirSync(lockDir);
    fs.writeFileSync(path.join(lockDir, 'pid'), String(holder.pid));

    const r = spawnSync('bash', [safeDb, 'backup'],
      { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /lock/i);
    assert.doesNotMatch(r.stdout, /Backed up/);
  } finally {
    holder.kill();
  }
});

test('a stale lock (dead PID) is stolen and the script proceeds', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir();
  const lockDir = lockDirFor(dbPath);
  fs.mkdirSync(lockDir);
  fs.writeFileSync(path.join(lockDir, 'pid'), '999999999'); // certainly dead

  const out = execFileSync('bash', [safeDb, 'backup'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.match(out, /Backed up/);
});

test('the lock is released after a successful run', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir();
  execFileSync('bash', [safeDb, 'backup'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.ok(!fs.existsSync(lockDirFor(dbPath)), 'lock dir must be removed on exit');
});

test('the lock is released even when the wrapped command fails', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir();
  const Database = require('better-sqlite3');
  const seed = new Database(dbPath);
  seed.exec('DROP TABLE Thread'); // makes reindex fail
  seed.close();

  const r = spawnSync('bash', [safeDb, 'reindex'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.equal(r.status, 1);
  assert.ok(!fs.existsSync(lockDirFor(dbPath)), 'lock dir must be removed even on failure');
});

// Fixture evict.sh can actually run against (Message.accountId + File table),
// so the only reason for it to fail below is the lock.
function makeEvictableFixtureDb() {
  const Database = require('better-sqlite3');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-mutex-fx-'));
  const dbPath = path.join(dir, 'edgehill.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE Message (id TEXT PRIMARY KEY, accountId TEXT, threadId TEXT, data TEXT, date INTEGER);
    CREATE TABLE MessageBody (id TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE File (id TEXT PRIMARY KEY, accountId TEXT, filename TEXT);
  `);
  db.prepare('INSERT INTO Message(id, accountId, threadId, data, date) VALUES(?,?,?,?,?)')
    .run('m1', 'acctA', 't1', '{}', 1);
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run('m1', 'hello');
  db.close();
  return dbPath;
}

test('evict.sh runs cleanly on the evictable fixture when NO lock is held (sanity for the next test)', () => {
  const dbPath = makeEvictableFixtureDb();
  const backupDir = freshBackupDir();
  const r = spawnSync('bash', [path.join(repo, 'scripts', 'evict.sh')],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.equal(r.status, 0, `expected clean run, got: ${r.stdout}${r.stderr}`);
});

test('evict.sh takes the same lock (blocked by a live holder)', () => {
  const dbPath = makeEvictableFixtureDb();
  const backupDir = freshBackupDir();
  const lockDir = lockDirFor(dbPath);

  const holder = spawn('sleep', ['30']);
  try {
    fs.mkdirSync(lockDir);
    fs.writeFileSync(path.join(lockDir, 'pid'), String(holder.pid));

    const r = spawnSync('bash', [path.join(repo, 'scripts', 'evict.sh')],
      { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /lock/i);
    assert.doesNotMatch(r.stdout, /Backed up/, 'must abort before touching the DB');
  } finally {
    holder.kill();
  }
});
