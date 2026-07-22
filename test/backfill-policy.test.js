'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { needsBackfill, selectBatch, batches, progress } =
  require('../plugin/courrier-backfill/lib/backfill-policy');

const sample = [
  { id: 'a', accountId: '1', hasBody: true },
  { id: 'b', accountId: '1', hasBody: false },
  { id: 'c', accountId: '2', hasBody: false },
  { id: 'd', accountId: '2', hasBody: false },
];

test('needsBackfill is true only when hasBody is false', () => {
  assert.equal(needsBackfill({ hasBody: false }), true);
  assert.equal(needsBackfill({ hasBody: true }), false);
  assert.equal(needsBackfill({}), true); // unknown → treat as missing
});

test('selectBatch returns the first N body-less ids in order', () => {
  assert.deepEqual(selectBatch(sample, 2), ['b', 'c']);
  assert.deepEqual(selectBatch(sample, 10), ['b', 'c', 'd']);
  assert.deepEqual(selectBatch([], 5), []);
});

test('batches splits all body-less ids into size-N chunks', () => {
  assert.deepEqual(batches(sample, 2), [['b', 'c'], ['d']]);
  assert.deepEqual(batches(sample, 5), [['b', 'c', 'd']]);
});

test('progress reports totals and percent done', () => {
  assert.deepEqual(progress(sample), { total: 4, missing: 3, done: 1, pct: 25 });
  assert.deepEqual(progress([]), { total: 0, missing: 0, done: 0, pct: 100 });
});
