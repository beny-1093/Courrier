'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { computeUsage } = require('../src/reindex/storage-usage');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-usage-'));
  const dbPath = path.join(dir, 'edgehill.db');
  const filesDir = path.join(dir, 'files');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE Message (id TEXT PRIMARY KEY, accountId TEXT, threadId TEXT, data TEXT, date INTEGER);
    CREATE TABLE MessageBody (id TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE File (id TEXT PRIMARY KEY, accountId TEXT, filename TEXT);
  `);
  return { db, dbPath, filesDir };
}

function putFile(filesDir, fileId, filename, contents) {
  const lc = fileId.toLowerCase();
  const dir = path.join(filesDir, lc.slice(0, 2), lc.slice(2, 4), lc);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), contents);
}

test('computeUsage reports zero on an empty mailbox', () => {
  const { db, dbPath, filesDir } = setup();
  db.close();
  const usage = computeUsage(dbPath, filesDir);
  assert.deepEqual(usage, { bodyBytes: 0, attachmentBytes: 0, totalBytes: 0, byAccount: {} });
});

test('sums body and on-disk attachment bytes for a single account', () => {
  const { db, dbPath, filesDir } = setup();
  db.prepare('INSERT INTO Message(id, accountId, threadId, data, date) VALUES(?,?,?,?,?)')
    .run('m1', 'acctA', 't1', '{}', 1);
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run('m1', '12345'); // 5 bytes
  db.prepare('INSERT INTO File(id, accountId, filename) VALUES(?,?,?)').run('file0001', 'acctA', 'x.pdf');
  putFile(filesDir, 'file0001', 'x.pdf', 'abcdefghij'); // 10 bytes
  db.close();

  const usage = computeUsage(dbPath, filesDir);
  assert.equal(usage.bodyBytes, 5);
  assert.equal(usage.attachmentBytes, 10);
  assert.equal(usage.totalBytes, 15);
  assert.deepEqual(usage.byAccount, { acctA: { bodyBytes: 5, attachmentBytes: 10, totalBytes: 15 } });
});

test('breaks totals down per account and sums the grand total across accounts', () => {
  const { db, dbPath, filesDir } = setup();
  db.prepare('INSERT INTO Message(id, accountId, threadId, data, date) VALUES(?,?,?,?,?)')
    .run('mA', 'acctA', 't1', '{}', 1);
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run('mA', 'aaaa'); // 4 bytes
  db.prepare('INSERT INTO Message(id, accountId, threadId, data, date) VALUES(?,?,?,?,?)')
    .run('mB', 'acctB', 't2', '{}', 1);
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run('mB', 'bb'); // 2 bytes
  db.close();

  const usage = computeUsage(dbPath, filesDir);
  assert.equal(usage.byAccount.acctA.bodyBytes, 4);
  assert.equal(usage.byAccount.acctB.bodyBytes, 2);
  assert.equal(usage.totalBytes, 6);
});

test('a File row whose on-disk file is missing (already evicted) contributes zero, not a crash', () => {
  const { db, dbPath, filesDir } = setup();
  db.prepare('INSERT INTO File(id, accountId, filename) VALUES(?,?,?)').run('ghost', 'acctA', 'gone.pdf');
  // no putFile() -- file absent on disk
  db.close();

  assert.doesNotThrow(() => computeUsage(dbPath, filesDir));
  const usage = computeUsage(dbPath, filesDir);
  assert.equal(usage.attachmentBytes, 0);
});

test('a NULL MessageBody value is not counted (already evicted body)', () => {
  const { db, dbPath, filesDir } = setup();
  db.prepare('INSERT INTO Message(id, accountId, threadId, data, date) VALUES(?,?,?,?,?)')
    .run('m1', 'acctA', 't1', '{}', 1);
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run('m1', null);
  db.close();

  const usage = computeUsage(dbPath, filesDir);
  assert.equal(usage.bodyBytes, 0);
  assert.deepEqual(usage.byAccount, {});
});
