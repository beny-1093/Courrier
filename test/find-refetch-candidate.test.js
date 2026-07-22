'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { findCandidate } = require('../src/reindex/find-refetch-candidate');

// Builds a minimal DB + files/ tree for candidate-selection tests only
// (distinct from the reindex fixture, which has no on-disk attachment files).
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-refetch-'));
  const dbPath = path.join(dir, 'edgehill.db');
  const filesDir = path.join(dir, 'files');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE Message (id TEXT PRIMARY KEY, threadId TEXT, data TEXT, date INTEGER);
    CREATE TABLE MessageBody (id TEXT PRIMARY KEY, value TEXT);
  `);
  return { db, dbPath, filesDir };
}

function putFile(filesDir, fileId, filename) {
  const lc = fileId.toLowerCase();
  const dir = path.join(filesDir, lc.slice(0, 2), lc.slice(2, 4), lc);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), 'x');
}

test('picks the most recent message with a body and an on-disk attachment', () => {
  const { db, dbPath, filesDir } = setup();
  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('older', 't:A', JSON.stringify({ files: [{ id: 'FileOld1', filename: 'old.pdf' }] }), 100);
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run('older', '<p>old</p>');
  putFile(filesDir, 'FileOld1', 'old.pdf');

  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('newer', 't:B', JSON.stringify({ files: [{ id: 'FileNew1', filename: 'new.pdf' }] }), 200);
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run('newer', '<p>new</p>');
  putFile(filesDir, 'FileNew1', 'new.pdf');
  db.close();

  const candidate = findCandidate(dbPath, filesDir);
  assert.equal(candidate.id, 'newer');
  assert.equal(candidate.fileId, 'FileNew1');
  assert.match(candidate.filePath, /new\.pdf$/);
});

test('skips messages whose attachment file is not actually on disk', () => {
  const { db, dbPath, filesDir } = setup();
  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('missingFile', 't:A', JSON.stringify({ files: [{ id: 'Ghost1', filename: 'ghost.pdf' }] }), 300);
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run('missingFile', '<p>ghost</p>');
  // no putFile() — file absent on disk

  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('real', 't:B', JSON.stringify({ files: [{ id: 'Real1', filename: 'real.pdf' }] }), 100);
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run('real', '<p>real</p>');
  putFile(filesDir, 'Real1', 'real.pdf');
  db.close();

  const candidate = findCandidate(dbPath, filesDir);
  assert.equal(candidate.id, 'real');
});

test('skips messages with no body (nothing to compare after re-fetch)', () => {
  const { db, dbPath, filesDir } = setup();
  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('noBody', 't:A', JSON.stringify({ files: [{ id: 'NoBody1', filename: 'x.pdf' }] }), 999);
  putFile(filesDir, 'NoBody1', 'x.pdf');
  // no MessageBody row inserted for 'noBody'
  db.close();

  const candidate = findCandidate(dbPath, filesDir);
  assert.equal(candidate, null);
});

test('returns null when no candidate exists', () => {
  const { db, dbPath, filesDir } = setup();
  db.close();
  assert.equal(findCandidate(dbPath, filesDir), null);
});
