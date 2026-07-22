'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const { makeFixtureDb } = require('./helpers/fixture-db');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'reindex.js');

test('CLI reindexes a given DB path and prints stats, exit 0', () => {
  const dbPath = makeFixtureDb();
  const out = execFileSync('node', [SCRIPT, dbPath], { encoding: 'utf8' });
  assert.match(out, /\[reindex\]/);
  assert.match(out, /"rows":2/);
  assert.match(out, /\[verify\].*"ok":true/s);
});

test('bare invocation refuses to touch the live DB (exit 2, no DB opened)', () => {
  // No path arg, no COURRIER_DB, no override → must refuse before opening any DB.
  const env = Object.assign({}, process.env, { COURRIER_DB: '', COURRIER_ALLOW_LIVE: '' });
  const r = spawnSync('node', [SCRIPT], { encoding: 'utf8', env });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Refusing to reindex the live Mailspring DB/);
  assert.doesNotMatch(r.stdout, /\[reindex\] \{/); // never got as far as running
});

test('an explicit COURRIER_DB path is allowed (safe-db.sh invocation path)', () => {
  const dbPath = makeFixtureDb();
  const env = Object.assign({}, process.env, { COURRIER_DB: dbPath, COURRIER_ALLOW_LIVE: '' });
  const out = execFileSync('node', [SCRIPT], { encoding: 'utf8', env });
  assert.match(out, /\[verify\].*"ok":true/s);
});
