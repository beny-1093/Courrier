'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { makeFixtureDb } = require('./helpers/fixture-db');

test('CLI reindexes a given DB path and prints stats, exit 0', () => {
  const dbPath = makeFixtureDb();
  const script = path.join(__dirname, '..', 'scripts', 'reindex.js');
  const out = execFileSync('node', [script, dbPath], { encoding: 'utf8' });
  assert.match(out, /\[reindex\]/);
  assert.match(out, /"rows":2/);
  assert.match(out, /\[verify\].*"ok":true/s);
});
