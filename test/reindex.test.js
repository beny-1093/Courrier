'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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

test('reindex caches stripped body text for future runs (Phase 4 text-preservation cache)', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const db = new Database(dbPath, { readonly: true });
  const row = db.prepare("SELECT text FROM CourrierTextCache WHERE id = ? AND kind = 'body'").get('m2');
  db.close();
  assert.equal(row.text, 'the secret pineapple codeword');
});

test('reindex falls back to cached body text after the MessageBody row is deleted (simulated eviction)', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath); // first pass populates the cache
  const seed = new Database(dbPath);
  seed.prepare('DELETE FROM MessageBody WHERE id = ?').run('m2'); // simulate eviction
  seed.close();

  const stats = reindex(dbPath);
  assert.equal(stats.bodiesFromCache, 1);
  const db = new Database(dbPath, { readonly: true });
  const hits = matchIds(db, 'pineapple');
  db.close();
  assert.deepEqual(hits, ['t:A']); // still findable even though the body row is gone
});

test('reindex caches and falls back to extracted attachment text after the file is evicted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-attach-cache-'));
  const dbPath = path.join(dir, 'edgehill.db');
  const filesDir = path.join(dir, 'files');
  const seed = new Database(dbPath);
  seed.exec(`
    CREATE TABLE Thread (id TEXT PRIMARY KEY, subject TEXT, data TEXT);
    CREATE TABLE Message (id TEXT PRIMARY KEY, threadId TEXT, data TEXT, date INTEGER);
    CREATE TABLE MessageBody (id TEXT PRIMARY KEY, value TEXT);
  `);
  seed.prepare('INSERT INTO Thread(id, subject, data) VALUES(?,?,?)')
    .run('t:C', 'Attachment thread', JSON.stringify({ folders: [], labels: [] }));
  seed.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)').run(
    'mC', 't:C',
    JSON.stringify({ from: [{ email: 'a@x.com' }], to: [{ email: 'b@x.com' }], files: [{ id: 'FileC1', filename: 'notes.txt' }] }),
    1
  );
  seed.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run('mC', '<p>see attached</p>');
  seed.close();

  const attDir = path.join(filesDir, 'fi', 'le', 'filec1');
  fs.mkdirSync(attDir, { recursive: true });
  fs.writeFileSync(path.join(attDir, 'notes.txt'), 'RARE_ATTACHMENT_KEYWORD inside the text file');

  let stats = reindex(dbPath, { filesDir });
  assert.equal(stats.attachmentsIndexed, 1);
  let db = new Database(dbPath, { readonly: true });
  assert.deepEqual(matchIds(db, 'RARE_ATTACHMENT_KEYWORD'), ['t:C']);
  db.close();

  fs.rmSync(attDir, { recursive: true, force: true }); // simulate eviction of the attachment file

  stats = reindex(dbPath, { filesDir });
  assert.equal(stats.attachmentsFromCache, 1);
  db = new Database(dbPath, { readonly: true });
  assert.deepEqual(matchIds(db, 'RARE_ATTACHMENT_KEYWORD'), ['t:C']); // still findable
  db.close();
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
