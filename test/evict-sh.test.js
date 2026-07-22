'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const repo = path.join(__dirname, '..');
const script = path.join(repo, 'scripts', 'evict.sh');
// COURRIER_SKIP_QUIT/NO_RELAUNCH keep the test from touching a real Mailspring.
const base = { COURRIER_SKIP_QUIT: '1', COURRIER_NO_RELAUNCH: '1' };

function runEnv(extra) {
  return Object.assign({}, process.env, base, extra);
}
function freshBackupDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-evict-bk-'));
}

// Two messages, 2000 bytes of body+attachment each (4000 total).
function makeFixtureDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-evict-fixture-'));
  const dbPath = path.join(dir, 'edgehill.db');
  const filesDir = path.join(dir, 'files');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE Message (id TEXT PRIMARY KEY, accountId TEXT, threadId TEXT, data TEXT, date INTEGER);
    CREATE TABLE MessageBody (id TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE File (id TEXT PRIMARY KEY, accountId TEXT, filename TEXT);
  `);
  for (const [id, date, fileId] of [['old', 1, 'FileOldSH1'], ['new', 2, 'FileNewSH1']]) {
    db.prepare('INSERT INTO Message(id, accountId, threadId, data, date) VALUES(?,?,?,?,?)')
      .run(id, 'acctA', `t:${id}`, JSON.stringify({ files: [{ id: fileId, filename: `${id}.txt` }] }), date);
    db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run(id, 'x'.repeat(1000));
    db.prepare('INSERT INTO File(id, accountId, filename) VALUES(?,?,?)').run(fileId, 'acctA', `${id}.txt`);
    const lc = fileId.toLowerCase();
    const attDir = path.join(filesDir, lc.slice(0, 2), lc.slice(2, 4), lc);
    fs.mkdirSync(attDir, { recursive: true });
    fs.writeFileSync(path.join(attDir, `${id}.txt`), 'y'.repeat(1000));
  }
  return { dbPath, filesDir };
}

test('evict.sh dry run (default) backs up and reports victims without deleting', () => {
  const { dbPath, filesDir } = makeFixtureDb();
  const backupDir = freshBackupDir();
  const out = execFileSync('bash', [script],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_FILES_DIR: filesDir, COURRIER_BACKUP_DIR: backupDir, COURRIER_CAP_BYTES: '2100' }) });
  assert.match(out, /Backed up/);
  assert.match(out, /"dryRun":true/);
  assert.match(out, /"victims":1/);

  const db = new Database(dbPath, { readonly: true });
  assert.ok(db.prepare('SELECT value FROM MessageBody WHERE id = ?').get('old').value, 'nothing deleted in dry run');
  db.close();
});

test('evict.sh --apply actually evicts the oldest message beyond the cap', () => {
  const { dbPath, filesDir } = makeFixtureDb();
  const backupDir = freshBackupDir();
  const out = execFileSync('bash', [script, '--apply'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_FILES_DIR: filesDir, COURRIER_BACKUP_DIR: backupDir, COURRIER_CAP_BYTES: '2100' }) });
  assert.match(out, /"dryRun":false/);
  assert.match(out, /"victims":1/);

  const db = new Database(dbPath, { readonly: true });
  assert.equal(db.prepare('SELECT value FROM MessageBody WHERE id = ?').get('old'), undefined, 'old body evicted');
  assert.ok(db.prepare('SELECT value FROM MessageBody WHERE id = ?').get('new').value, 'new body kept');
  db.close();
});

test('a failing evict.js restores the backup and exits non-zero', () => {
  const { dbPath, filesDir } = makeFixtureDb();
  const backupDir = freshBackupDir();
  const seed = new Database(dbPath);
  seed.exec('DROP TABLE File'); // makes evict() throw inside computeUsage()
  seed.close();
  const r = spawnSync('bash', [script, '--apply'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_FILES_DIR: filesDir, COURRIER_BACKUP_DIR: backupDir, COURRIER_CAP_BYTES: '0' }) });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /Eviction FAILED/);
  assert.match(r.stdout + r.stderr, /Restored/);
});

test('evict.js falls back to the courrier-storage config.json cap when COURRIER_CAP_BYTES is unset', () => {
  const { dbPath, filesDir } = makeFixtureDb();
  const configPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-evict-cfg-')), 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({ '*': { 'courrier-storage': { capMB: 1 } } })); // 1MB cap, far above the 4000-byte fixture

  const out = execFileSync('node', [path.join(repo, 'scripts', 'evict.js'), dbPath], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { COURRIER_FILES_DIR: filesDir, COURRIER_CONFIG: configPath }),
  });
  const stats = JSON.parse(out.replace(/^\[evict\]\s*/, ''));
  assert.equal(stats.capBytes, 1 * 1024 * 1024); // proves the config.json value was actually picked up
  assert.equal(stats.victims, 0); // and correctly applied: nothing exceeds a 1MB cap here
});

test('evict.sh rejects unknown arguments instead of silently dry-running', () => {
  const { dbPath, filesDir } = makeFixtureDb();
  const backupDir = freshBackupDir();
  const r = spawnSync('bash', [script, '--aply'], // typo of --apply
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_FILES_DIR: filesDir, COURRIER_BACKUP_DIR: backupDir }) });
  assert.equal(r.status, 2);
  assert.match(r.stdout + r.stderr, /usage/i);
});
