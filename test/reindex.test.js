'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { reindex } = require('../src/reindex/reindex');
const { makeFixtureDb } = require('./helpers/fixture-db');

function matchIds(db, expr) {
  return db.prepare('SELECT content_id FROM ThreadSearch WHERE ThreadSearch MATCH ?')
    .all(expr).map((r) => r.content_id);
}

test('reindex reports one FTS row per thread', () => {
  const dbPath = makeFixtureDb();
  const stats = reindex(dbPath);
  assert.equal(stats.threads, 2);
  assert.equal(stats.rows, 2);
  assert.equal(stats.messagesSeen, 4);
  assert.equal(stats.missingBodies, 1); // m3 has no MessageBody
});

test('deep-in-thread keyword becomes findable (primary coverage win)', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const db = new Database(dbPath, { readonly: true });
  assert.deepEqual(matchIds(db, 'pineapple'), ['t:A']);   // was 0 before
  db.close();
});

test('attachment filename and participant address are findable', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const db = new Database(dbPath, { readonly: true });
  assert.deepEqual(matchIds(db, 'facture2024'), ['t:A']);
  assert.deepEqual(matchIds(db, 'byconsulting'), ['t:A']);
  // A term containing '.' must be phrase-quoted for FTS5 (bare "example.fr" is a
  // syntax error). Mailspring's own query builder quotes terms; the raw test query
  // must do the same.
  assert.deepEqual(matchIds(db, '"example.fr"'), ['t:A']);
  db.close();
});

test('rowid and content_id are preserved (result linking intact)', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const db = new Database(dbPath, { readonly: true });
  const linked = db.prepare(
    'SELECT COUNT(*) c FROM ThreadSearch ts JOIN Thread t ON t.rowid = ts.rowid AND t.id = ts.content_id'
  ).get().c;
  assert.equal(linked, 2);
  db.close();
});

test('new tokenizer is applied', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const db = new Database(dbPath, { readonly: true });
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name='ThreadSearch'").get().sql;
  assert.match(sql, /remove_diacritics 2/);
  db.close();
});

test('reindex is idempotent (second run keeps counts stable)', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const stats = reindex(dbPath);
  assert.equal(stats.rows, 2);
});

// Safety-critical: the rebuild runs against the user's ONLY ThreadSearch copy.
// A failure anywhere in the transaction must roll back the DROP+CREATE+inserts,
// leaving the original index byte-for-byte intact.
test('a failure during rebuild rolls back, leaving the original index intact', () => {
  const dbPath = makeFixtureDb();
  const snapshot = () => {
    const db = new Database(dbPath, { readonly: true });
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='ThreadSearch'").get().sql;
    const rows = db.prepare('SELECT rowid, content_id, subject, to_, from_, categories, body FROM ThreadSearch ORDER BY rowid').all();
    db.close();
    return { schema, rows };
  };
  const before = snapshot();
  // An unknown tokenizer makes CREATE VIRTUAL TABLE throw *after* the DROP, inside
  // the transaction — the strongest test that the DROP is rolled back too.
  assert.throws(() => reindex(dbPath, { tokenizer: 'no_such_tokenizer_xyz' }), /no such tokenizer/);
  const after = snapshot();
  assert.equal(after.schema, before.schema, 'original tokenizer/schema must be preserved');
  assert.deepEqual(after.rows, before.rows, 'original index rows must be untouched');
});

test('malformed Message.data JSON is tolerated (does not crash the rebuild)', () => {
  const dbPath = makeFixtureDb();
  const seed = new Database(dbPath);
  seed.prepare("INSERT INTO Message(id, threadId, data, date) VALUES('mX', 't:B', 'not valid json', 9)").run();
  seed.close();
  let stats;
  assert.doesNotThrow(() => { stats = reindex(dbPath); });
  assert.equal(stats.rows, 2);            // both threads still indexed
  assert.equal(stats.messagesSeen, 5);    // the garbage message was counted, not skipped
  const db = new Database(dbPath, { readonly: true });
  assert.deepEqual(matchIds(db, 'pineapple'), ['t:A']); // good data still indexed alongside garbage
  db.close();
});
