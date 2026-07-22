'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeFixtureDb } = require('./helpers/fixture-db');

const repo = path.join(__dirname, '..');
const script = path.join(repo, 'scripts', 'safe-db.sh');
// COURRIER_SKIP_QUIT/NO_RELAUNCH keep the test from touching a real Mailspring.
const env = Object.assign({}, process.env, { COURRIER_SKIP_QUIT: '1', COURRIER_NO_RELAUNCH: '1' });

test('safe-db.sh reindex backs up then rebuilds the index', () => {
  const dbPath = makeFixtureDb();
  const runEnv = Object.assign({}, env, { COURRIER_DB: dbPath });
  const out = execFileSync('bash', [script, 'reindex'], { encoding: 'utf8', env: runEnv });
  assert.match(out, /Backed up/);
  assert.match(out, /Reindex OK/);

  const db = new Database(dbPath, { readonly: true });
  const hits = db.prepare("SELECT content_id FROM ThreadSearch WHERE ThreadSearch MATCH 'pineapple'").all();
  assert.deepEqual(hits.map((r) => r.content_id), ['t:A']);
  db.close();

  const backups = fs.readdirSync(path.join(repo, '.backups')).filter((f) => f.startsWith('edgehill.db-'));
  assert.ok(backups.length >= 1);
});
