'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { ensureCacheSchema, getCachedText, setCachedText } = require('../src/reindex/text-cache');

function memDb() {
  const db = new Database(':memory:');
  ensureCacheSchema(db);
  return db;
}

test('getCachedText returns null when nothing cached yet', () => {
  const db = memDb();
  assert.equal(getCachedText(db, 'msg1', 'body'), null);
});

test('setCachedText then getCachedText round-trips the text', () => {
  const db = memDb();
  setCachedText(db, 'msg1', 'body', 'hello world');
  assert.equal(getCachedText(db, 'msg1', 'body'), 'hello world');
});

test('body and attachment caches are independent per id', () => {
  const db = memDb();
  setCachedText(db, 'file1', 'attachment', 'pdf contents');
  assert.equal(getCachedText(db, 'file1', 'body'), null);
  assert.equal(getCachedText(db, 'file1', 'attachment'), 'pdf contents');
});

test('setCachedText overwrites a previous value for the same id+kind', () => {
  const db = memDb();
  setCachedText(db, 'msg1', 'body', 'first version');
  setCachedText(db, 'msg1', 'body', 'second version');
  assert.equal(getCachedText(db, 'msg1', 'body'), 'second version');
});

test('setCachedText ignores empty text (never overwrites a real cached value with nothing)', () => {
  const db = memDb();
  setCachedText(db, 'msg1', 'body', 'kept');
  setCachedText(db, 'msg1', 'body', '');
  assert.equal(getCachedText(db, 'msg1', 'body'), 'kept');
});

test('ensureCacheSchema is idempotent (safe to call every reindex run)', () => {
  const db = memDb();
  setCachedText(db, 'msg1', 'body', 'kept');
  assert.doesNotThrow(() => ensureCacheSchema(db));
  assert.equal(getCachedText(db, 'msg1', 'body'), 'kept');
});
