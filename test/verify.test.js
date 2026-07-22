'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { reindex } = require('../src/reindex/reindex');
const { verify } = require('../src/reindex/verify');
const { makeFixtureDb } = require('./helpers/fixture-db');

test('verify passes on a rebuilt DB and runs golden queries', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const result = verify(dbPath, [
    { match: 'pineapple', expect: 't:A' },
    { match: 'facture2024', expect: 't:A' },
    { match: 'banana', expect: 't:B' },
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.integrity, 'ok');
  assert.equal(result.tsCount, 2);
  assert.equal(result.thCount, 2);
  assert.equal(result.linked, 2);
  assert.ok(result.goldenResults.every((g) => g.ok));
});

test('verify fails when a golden query does not hit its expected thread', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const result = verify(dbPath, [{ match: 'pineapple', expect: 't:B' }]);
  assert.equal(result.ok, false);
});

test('verify never certifies an empty index (zero threads)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-empty-'));
  const dbPath = path.join(dir, 'edgehill.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE Thread (id TEXT PRIMARY KEY, subject TEXT, data TEXT);
    CREATE VIRTUAL TABLE ThreadSearch USING fts5(content_id UNINDEXED, subject, to_, from_, categories, body);
  `);
  db.close();
  const result = verify(dbPath, []);
  assert.equal(result.thCount, 0);
  assert.equal(result.tsCount, 0);
  assert.equal(result.ok, false); // 0 === 0 must NOT be treated as a pass
});

test('a malformed golden MATCH fails closed instead of throwing', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  let result;
  // bare 'example.fr' is an FTS5 syntax error (the '.') — verify must not throw
  assert.doesNotThrow(() => { result = verify(dbPath, [{ match: 'example.fr', expect: 't:A' }]); });
  assert.equal(result.ok, false);
  assert.equal(result.goldenResults[0].ok, false);
  assert.ok(result.goldenResults[0].error, 'the FTS5 error message should be captured');
});
