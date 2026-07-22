'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { aggregateUsage, formatBytes } = require('../plugin/courrier-storage/lib/usage');

test('formatBytes renders human-readable sizes', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(999), '999 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatBytes(4 * 1024 * 1024 * 1024), '4.0 GB');
});

test('aggregateUsage combines body rows and attachment sizes per account', () => {
  const bodyRows = [
    { accountId: 'a1', bytes: 1000 },
    { accountId: 'a2', bytes: 500 },
  ];
  const fileRows = [
    { id: 'f1', accountId: 'a1' },
    { id: 'f2', accountId: 'a1' },
    { id: 'f3', accountId: 'a2' },
  ];
  const sizes = { f1: 200, f2: 300, f3: 0 }; // f3 not on disk
  const usage = aggregateUsage(bodyRows, fileRows, (fileId) => sizes[fileId] || 0);

  assert.deepEqual(usage.byAccount.a1, { bodyBytes: 1000, attachmentBytes: 500, totalBytes: 1500 });
  assert.deepEqual(usage.byAccount.a2, { bodyBytes: 500, attachmentBytes: 0, totalBytes: 500 });
  assert.equal(usage.totalBytes, 2000);
  assert.equal(usage.attachmentBytes, 500);
  assert.equal(usage.bodyBytes, 1500);
});

test('aggregateUsage tolerates empty inputs', () => {
  const usage = aggregateUsage([], [], () => 0);
  assert.equal(usage.totalBytes, 0);
  assert.deepEqual(usage.byAccount, {});
});

test('aggregateUsage skips rows with no accountId rather than inventing a bucket', () => {
  const usage = aggregateUsage([{ accountId: null, bytes: 100 }], [{ id: 'f1', accountId: '' }], () => 50);
  assert.deepEqual(usage.byAccount, {});
  // unattributed bytes still count toward the grand total (they exist on disk)
  assert.equal(usage.totalBytes, 150);
});
