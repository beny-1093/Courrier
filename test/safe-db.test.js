'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeFixtureDb } = require('./helpers/fixture-db');

const repo = path.join(__dirname, '..');
const script = path.join(repo, 'scripts', 'safe-db.sh');
// COURRIER_SKIP_QUIT/NO_RELAUNCH keep the test from touching a real Mailspring.
const base = { COURRIER_SKIP_QUIT: '1', COURRIER_NO_RELAUNCH: '1' };

function runEnv(extra) {
  return Object.assign({}, process.env, base, extra);
}
function freshBackupDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-bk-'));
}
function matchCount(dbPath, term) {
  const db = new Database(dbPath, { readonly: true });
  const n = db.prepare('SELECT content_id FROM ThreadSearch WHERE ThreadSearch MATCH ?').all(term).length;
  db.close();
  return n;
}

test('safe-db.sh reindex backs up then rebuilds the index', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir();
  const out = execFileSync('bash', [script, 'reindex'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.match(out, /Backed up/);
  assert.match(out, /Reindex OK/);
  assert.equal(matchCount(dbPath, 'pineapple'), 1); // deep keyword now findable
  const backups = fs.readdirSync(backupDir).filter((f) => f.startsWith('edgehill.db-'));
  assert.ok(backups.length >= 1);
});

test('rollback with no backups reports it and exits 1 (not a silent death)', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir(); // empty
  const r = spawnSync('bash', [script, 'rollback'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /No backup to restore/);
});

test('reindex then rollback restores the pre-reindex DB', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir();
  const env = runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir });
  assert.equal(matchCount(dbPath, 'pineapple'), 0);           // before: not findable
  execFileSync('bash', [script, 'reindex'], { encoding: 'utf8', env });
  assert.equal(matchCount(dbPath, 'pineapple'), 1);           // after reindex: findable
  execFileSync('bash', [script, 'rollback'], { encoding: 'utf8', env });
  assert.equal(matchCount(dbPath, 'pineapple'), 0);           // after rollback: back to original
});

test('backup command backs up without reindexing or relaunching', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir();
  const before = matchCount(dbPath, 'pineapple');
  const out = execFileSync('bash', [script, 'backup'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.match(out, /Backed up/);
  assert.doesNotMatch(out, /Reindex/);
  assert.equal(matchCount(dbPath, 'pineapple'), before); // untouched, no reindex ran
  const backups = fs.readdirSync(backupDir).filter((f) => f.startsWith('edgehill.db-'));
  assert.ok(backups.length >= 1);
});

test('a failing reindex restores the backup and exits non-zero', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir();
  const seed = new Database(dbPath);
  seed.exec('DROP TABLE Thread');   // makes reindex throw "no such table: Thread"
  seed.close();
  const r = spawnSync('bash', [script, 'reindex'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /Reindex FAILED/);
  assert.match(r.stdout + r.stderr, /Restored/);
});

// Regression: the prune kept nothing when BACKUP_DIR contained a space. The
// nightly launchd jobs run from the runtime mirror at
// "~/Library/Application Support/Courrier", so every path the old
// `ls -1t ... | xargs rm -f` pipeline emitted was split at "Application
// Support"; rm got two nonexistent paths, failed, and `|| true` swallowed it.
// 295 snapshots / 63 GB had accumulated by 2026-12-20.
function spacedBackupDir() {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-bk-')),
    'Application Support', 'Courrier', '.backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test('backup prunes to the 3 newest even when BACKUP_DIR contains a space', () => {
  const dbPath = makeFixtureDb();
  const backupDir = spacedBackupDir();
  assert.ok(backupDir.includes(' '), 'fixture must exercise the space');

  // Five older snapshots; the run below adds a sixth (dated today).
  const seeded = ['20200101-000001', '20200102-000002', '20200103-000003',
    '20200104-000004', '20200105-000005'].map((ts) => `edgehill.db-${ts}.tar.gz`);
  for (const name of seeded) fs.writeFileSync(path.join(backupDir, name), 'stub');

  const out = execFileSync('bash', [script, 'backup'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.match(out, /Backed up/);

  const left = fs.readdirSync(backupDir).filter((f) => f.startsWith('edgehill.db-')).sort();
  assert.deepEqual(left.length, 3, `expected 3 snapshots, found ${left.length}: ${left.join(', ')}`);
  // Newest-first by the timestamp in the name: today's run plus the two newest seeds.
  const fresh = left.filter((f) => !seeded.includes(f));
  assert.equal(fresh.length, 1, 'the snapshot just taken must survive');
  assert.deepEqual(left.filter((f) => seeded.includes(f)),
    ['edgehill.db-20200104-000004.tar.gz', 'edgehill.db-20200105-000005.tar.gz']);
});
