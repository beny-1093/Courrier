'use strict';
const test = require('node:test');
const assert = require('node:assert');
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
