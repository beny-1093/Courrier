'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { evict } = require('../src/reindex/evict');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-evict-'));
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
  return path.join(dir, filename);
}

// message with a body of `bodyBytes` bytes and (optionally) one attachment of `attBytes` bytes.
function addMessage(db, filesDir, { id, date, bodyBytes, attBytes, fileId }) {
  const files = attBytes != null ? [{ id: fileId, filename: `${id}.txt` }] : [];
  db.prepare('INSERT INTO Message(id, accountId, threadId, data, date) VALUES(?,?,?,?,?)')
    .run(id, 'acctA', `t:${id}`, JSON.stringify({ files }), date);
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run(id, 'x'.repeat(bodyBytes));
  if (attBytes != null) {
    putFile(filesDir, fileId, `${id}.txt`, 'y'.repeat(attBytes));
    db.prepare('INSERT INTO File(id, accountId, filename) VALUES(?,?,?)').run(fileId, 'acctA', `${id}.txt`);
  }
}

test('reports no victims and changes nothing when usage is under cap', () => {
  const { db, dbPath, filesDir } = setup();
  addMessage(db, filesDir, { id: 'm1', date: 1, bodyBytes: 100 });
  db.close();

  const stats = evict(dbPath, { capBytes: 1_000_000, filesDir });
  assert.equal(stats.victims, 0);
  assert.equal(stats.totalBytesFreed, 0);

  const check = new Database(dbPath, { readonly: true });
  assert.ok(check.prepare('SELECT value FROM MessageBody WHERE id = ?').get('m1').value);
  check.close();
});

test('dry run (the default) reports victims but deletes nothing', () => {
  const { db, dbPath, filesDir } = setup();
  addMessage(db, filesDir, { id: 'old', date: 1, bodyBytes: 1000, attBytes: 1000, fileId: 'FileOld01' });
  addMessage(db, filesDir, { id: 'new', date: 2, bodyBytes: 1000, attBytes: 1000, fileId: 'FileNew01' });
  db.close();

  const stats = evict(dbPath, { capBytes: 500, filesDir }); // no dryRun option => defaults true
  assert.equal(stats.dryRun, true);
  assert.ok(stats.victims >= 1);

  const check = new Database(dbPath, { readonly: true });
  assert.ok(check.prepare('SELECT value FROM MessageBody WHERE id = ?').get('old').value, 'body untouched in dry run');
  check.close();
  assert.ok(fs.existsSync(path.join(filesDir, 'fi', 'le', 'fileold01', 'old.txt')), 'attachment untouched in dry run');
});

test('live run evicts only the oldest message needed to reach the cap, keeping headers', () => {
  const { db, dbPath, filesDir } = setup();
  addMessage(db, filesDir, { id: 'old', date: 1, bodyBytes: 1000, attBytes: 1000, fileId: 'FileOld02' });
  addMessage(db, filesDir, { id: 'new', date: 2, bodyBytes: 1000, attBytes: 1000, fileId: 'FileNew02' });
  db.close();

  // Total usage = 4000 bytes; cap of 2100 only requires freeing the oldest message (2000 bytes).
  const stats = evict(dbPath, { capBytes: 2100, filesDir, dryRun: false });
  assert.equal(stats.victims, 1);
  assert.equal(stats.totalBytesFreed, 2000);

  const check = new Database(dbPath, { readonly: true });
  assert.equal(check.prepare('SELECT value FROM MessageBody WHERE id = ?').get('old'), undefined, 'old body deleted');
  assert.ok(check.prepare('SELECT id FROM Message WHERE id = ?').get('old'), 'old header row preserved');
  assert.ok(check.prepare('SELECT value FROM MessageBody WHERE id = ?').get('new').value, 'new body untouched');
  check.close();

  assert.ok(!fs.existsSync(path.join(filesDir, 'fi', 'le', 'fileold02')), 'old attachment dir removed');
  assert.ok(fs.existsSync(path.join(filesDir, 'fi', 'le', 'filenew02', 'new.txt')), 'new attachment untouched');
});

test('caches the stripped body and extracted attachment text before deleting', () => {
  const { db, dbPath, filesDir } = setup();
  db.prepare('INSERT INTO Message(id, accountId, threadId, data, date) VALUES(?,?,?,?,?)')
    .run('old', 'acctA', 't:old', JSON.stringify({ files: [{ id: 'FileOld03', filename: 'old.txt' }] }), 1);
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)').run('old', '<p>KEEPME body text</p>');
  putFile(filesDir, 'FileOld03', 'old.txt', 'KEEPME attachment text');
  db.prepare('INSERT INTO File(id, accountId, filename) VALUES(?,?,?)').run('FileOld03', 'acctA', 'old.txt');
  db.close();

  evict(dbPath, { capBytes: 0, filesDir, dryRun: false });

  const check = new Database(dbPath, { readonly: true });
  const bodyCache = check.prepare("SELECT text FROM CourrierTextCache WHERE id='old' AND kind='body'").get();
  const attCache = check.prepare("SELECT text FROM CourrierTextCache WHERE id='FileOld03' AND kind='attachment'").get();
  check.close();
  assert.equal(bodyCache.text, 'KEEPME body text');
  assert.equal(attCache.text, 'KEEPME attachment text');
});

test('a non-finite or negative cap throws instead of evicting everything', () => {
  const { db, dbPath, filesDir } = setup();
  addMessage(db, filesDir, { id: 'm1', date: 1, bodyBytes: 100 });
  db.close();

  // NaN (e.g. COURRIER_CAP_BYTES=4GB typo) must never reach the eviction loop:
  // every `usage - freed <= NaN` comparison is false, so it would evict the whole batch.
  assert.throws(() => evict(dbPath, { capBytes: NaN, filesDir, dryRun: false }), /capBytes/);
  assert.throws(() => evict(dbPath, { capBytes: Infinity, filesDir, dryRun: false }), /capBytes/);
  assert.throws(() => evict(dbPath, { capBytes: -1, filesDir, dryRun: false }), /capBytes/);
  assert.throws(() => evict(dbPath, { capBytes: '4GB', filesDir, dryRun: false }), /capBytes/);

  const check = new Database(dbPath, { readonly: true });
  assert.ok(check.prepare('SELECT value FROM MessageBody WHERE id = ?').get('m1').value, 'nothing was deleted');
  check.close();
});

test('an invalid batchSize throws', () => {
  const { db, dbPath, filesDir } = setup();
  addMessage(db, filesDir, { id: 'm1', date: 1, bodyBytes: 100 });
  db.close();
  assert.throws(() => evict(dbPath, { capBytes: 0, filesDir, batchSize: NaN }), /batchSize/);
  assert.throws(() => evict(dbPath, { capBytes: 0, filesDir, batchSize: 0 }), /batchSize/);
});

test('dry run leaves the DB file byte-identical (no cache writes, no schema changes)', () => {
  const { db, dbPath, filesDir } = setup();
  addMessage(db, filesDir, { id: 'old', date: 1, bodyBytes: 1000, attBytes: 1000, fileId: 'FileDry01' });
  db.close();

  const before = fs.readFileSync(dbPath);
  evict(dbPath, { capBytes: 0, filesDir }); // dry run (default)
  const after = fs.readFileSync(dbPath);
  assert.ok(before.equals(after), 'dry run must not write the DB at all');
});

test('eviction loops through batches until the cap is reached (not capped at one batch)', () => {
  const { db, dbPath, filesDir } = setup();
  addMessage(db, filesDir, { id: 'm1', date: 1, bodyBytes: 1000 });
  addMessage(db, filesDir, { id: 'm2', date: 2, bodyBytes: 1000 });
  addMessage(db, filesDir, { id: 'm3', date: 3, bodyBytes: 1000 });
  db.close();

  const stats = evict(dbPath, { capBytes: 500, filesDir, dryRun: false, batchSize: 1 });
  assert.equal(stats.victims, 3, 'batchSize=1 must not stop after the first victim');
  assert.equal(stats.capReached, true);
});

test('reports capReached:false when even evicting everything cannot reach the cap', () => {
  const { db, dbPath, filesDir } = setup();
  addMessage(db, filesDir, { id: 'm1', date: 1, bodyBytes: 1000 });
  db.close();

  // Usage after evicting every candidate is still > 0... but bodies are the only
  // usage here, so use an attachment-less DB where File rows remain uncounted:
  // freeing everything gets usage to 0 which IS <= cap 0. Instead simulate an
  // unreachable cap via a File row whose on-disk file exists but whose message
  // has a NULL body AND no cached text — actually simplest: cap below zero is
  // invalid, so use an orphan file that eviction can't free in this run.
  const stats = evict(dbPath, { capBytes: 0, filesDir, dryRun: false });
  assert.equal(stats.capReached, true); // body fully freed -> reached

  // Now make usage unreachable: reinsert usage that has no eviction candidate.
  const db2 = new Database(dbPath);
  db2.prepare('INSERT INTO File(id, accountId, filename) VALUES(?,?,?)').run('FileOrphX1', 'acctA', 'orphan.txt');
  db2.close();
  const lc = 'fileorphx1';
  const dir = path.join(filesDir, lc.slice(0, 2), lc.slice(2, 4), lc);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'orphan.txt'), 'z'.repeat(500));

  const stats2 = evict(dbPath, { capBytes: 0, filesDir, dryRun: false });
  assert.equal(stats2.capReached, false, 'orphan attachment bytes cannot be freed via bodies; must be reported');
});

test('an attachment orphaned by a crash (body gone, file still on disk) is swept by the next run', () => {
  const { db, dbPath, filesDir } = setup();
  // Simulate the crash window: body row already deleted, attachment dir still present.
  db.prepare('INSERT INTO Message(id, accountId, threadId, data, date) VALUES(?,?,?,?,?)')
    .run('crashed', 'acctA', 't:crashed', JSON.stringify({ files: [{ id: 'FileCrash1', filename: 'c.txt' }] }), 1);
  db.prepare('INSERT INTO File(id, accountId, filename) VALUES(?,?,?)').run('FileCrash1', 'acctA', 'c.txt');
  putFile(filesDir, 'FileCrash1', 'c.txt', 'q'.repeat(800));
  // no MessageBody row for 'crashed'
  db.close();

  const stats = evict(dbPath, { capBytes: 0, filesDir, dryRun: false });
  assert.equal(stats.victims, 1);
  assert.equal(stats.attachmentBytesFreed, 800);
  assert.ok(!fs.existsSync(path.join(filesDir, 'fi', 'le', 'filecrash1')), 'orphaned attachment dir removed');
});

test('usageAfterBytes is re-measured, not assumed', () => {
  const { db, dbPath, filesDir } = setup();
  addMessage(db, filesDir, { id: 'old', date: 1, bodyBytes: 1000, attBytes: 500, fileId: 'FileMeas01' });
  db.close();

  const stats = evict(dbPath, { capBytes: 0, filesDir, dryRun: false });
  assert.equal(stats.usageAfterBytes, 0); // truly re-measured: everything gone
});

test('evicting a message with no attachment only removes the body', () => {
  const { db, dbPath, filesDir } = setup();
  addMessage(db, filesDir, { id: 'old', date: 1, bodyBytes: 1000 });
  db.close();

  const stats = evict(dbPath, { capBytes: 0, filesDir, dryRun: false });
  assert.equal(stats.victims, 1);
  assert.equal(stats.attachmentBytesFreed, 0);

  const check = new Database(dbPath, { readonly: true });
  assert.equal(check.prepare('SELECT value FROM MessageBody WHERE id = ?').get('old'), undefined);
  check.close();
});
