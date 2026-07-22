'use strict';
const Database = require('better-sqlite3');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Builds a temp on-disk SQLite file shaped like Mailspring's edgehill.db,
// seeded with a deterministic scenario, and returns its path.
// Scenario:
//   Thread A (t:A), 3 messages:
//     m1 body "hello world"                       (participant yassine@byconsulting.co -> client@example.fr)
//     m2 body "the secret pineapple codeword"     (deep-in-thread keyword)
//     m3 no body, one attachment "facture2024.pdf"
//   Thread B (t:B), 1 message "unrelated banana"
//   Original ThreadSearch seeded to mimic "today": only m1's body indexed for A.
function makeFixtureDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-fixture-'));
  const dbPath = path.join(dir, 'edgehill.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE Thread (id TEXT PRIMARY KEY, subject TEXT, data TEXT);
    CREATE TABLE Message (id TEXT PRIMARY KEY, threadId TEXT, data TEXT, date INTEGER);
    CREATE TABLE MessageBody (id TEXT PRIMARY KEY, value TEXT);
    CREATE VIRTUAL TABLE ThreadSearch USING fts5(
      tokenize='porter unicode61', content_id UNINDEXED, subject, to_, from_, categories, body);
  `);

  const threadData = JSON.stringify({
    folders: [{ path: 'INBOX', role: 'inbox' }],
    labels: [{ name: 'Clients' }],
  });
  db.prepare('INSERT INTO Thread(id, subject, data) VALUES(?,?,?)')
    .run('t:A', 'Devis facture 2024', threadData);
  db.prepare('INSERT INTO Thread(id, subject, data) VALUES(?,?,?)')
    .run('t:B', 'Random note', JSON.stringify({ folders: [], labels: [] }));

  const from = [{ email: 'yassine@byconsulting.co', name: 'Yassine Ben Yacoub' }];
  const to = [{ email: 'client@example.fr', name: 'Le Client' }];
  const mkMsg = (id, extra) => JSON.stringify(Object.assign({ from, to, cc: [], bcc: [] }, extra));

  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('m1', 't:A', mkMsg('m1', {}), 1);
  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('m2', 't:A', mkMsg('m2', {}), 2);
  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('m3', 't:A', mkMsg('m3', {
      files: [{ filename: 'facture2024.pdf', contentType: 'application/pdf', messageId: 'm3' }],
    }), 3);
  // Thread B has its own distinct participants (must NOT overlap Thread A's,
  // so participant-address searches resolve to a single thread).
  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('m4', 't:B', JSON.stringify({
      from: [{ email: 'news@banana.org', name: 'Banana News' }],
      to: [{ email: 'reader@banana.org', name: 'Reader' }],
      cc: [], bcc: [],
    }), 1);

  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)')
    .run('m1', '<html><body><p>hello world</p></body></html>');
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)')
    .run('m2', '<div>the secret <b>pineapple</b> codeword</div>');
  // m3 intentionally has NO MessageBody row (attachment-only).
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)')
    .run('m4', '<p>unrelated banana</p>');

  // Seed "today's" search index: only m1's plaintext for thread A, mapped to A's rowid/id.
  const aRow = db.prepare('SELECT rowid FROM Thread WHERE id = ?').get('t:A');
  db.prepare(`INSERT INTO ThreadSearch(rowid, content_id, subject, to_, from_, categories, body)
              VALUES(?,?,?,?,?,?,?)`)
    .run(aRow.rowid, 't:A', 'Devis facture 2024', 'Le Client', 'Yassine Ben Yacoub', 'INBOX', 'hello world');

  db.close();
  return dbPath;
}

module.exports = { makeFixtureDb };
