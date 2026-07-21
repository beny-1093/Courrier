'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { makeFixtureDb } = require('./helpers/fixture-db');

test('fixture has the expected tables and seed rows', () => {
  const db = new Database(makeFixtureDb(), { readonly: true });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM Thread').get().c, 2);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM Message').get().c, 4);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM MessageBody').get().c, 3);
  // "today" cannot find the deep keyword:
  const hits = db.prepare("SELECT content_id FROM ThreadSearch WHERE ThreadSearch MATCH 'pineapple'").all();
  assert.equal(hits.length, 0);
  db.close();
});
