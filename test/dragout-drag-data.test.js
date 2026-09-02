'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseThreadsPayload, MAILSPRING_THREADS_KEY } = require('../plugin/courrier-dragout/lib/drag-data');

// Mailspring's own thread-list handler (internal_packages/thread-list/lib/thread-list.js
// _onDragItems) writes exactly this shape for its internal drag-to-folder feature:
//   dataTransfer.setData('mailspring-threads-data', JSON.stringify({threadIds, accountIds}))
// We piggyback on it rather than re-deriving the selection, so we always agree with
// what the app itself thinks is being dragged.

function fakeDataTransfer(map) {
  return { getData: (k) => (k in map ? map[k] : '') };
}

test('exposes the exact key Mailspring uses', () => {
  assert.equal(MAILSPRING_THREADS_KEY, 'mailspring-threads-data');
});

test('parses a real single-thread payload', () => {
  const dt = fakeDataTransfer({
    'mailspring-threads-data': JSON.stringify({ threadIds: ['t:1'], accountIds: ['a1'] }),
  });
  assert.deepEqual(parseThreadsPayload(dt), { threadIds: ['t:1'], accountIds: ['a1'] });
});

test('parses a multi-select payload', () => {
  const dt = fakeDataTransfer({
    'mailspring-threads-data': JSON.stringify({ threadIds: ['t:1', 't:2'], accountIds: ['a1', 'a2'] }),
  });
  assert.deepEqual(parseThreadsPayload(dt).threadIds, ['t:1', 't:2']);
});

test('returns null when this is not a thread drag (e.g. dragging an attachment or text)', () => {
  assert.equal(parseThreadsPayload(fakeDataTransfer({})), null);
  assert.equal(parseThreadsPayload(fakeDataTransfer({ 'text/plain': 'hello' })), null);
});

test('returns null on malformed JSON instead of throwing into the drag handler', () => {
  // Throwing inside dragstart would break Mailspring's own drag-to-folder.
  assert.equal(parseThreadsPayload(fakeDataTransfer({ 'mailspring-threads-data': 'not json' })), null);
});

test('returns null when the payload has no thread ids', () => {
  assert.equal(parseThreadsPayload(fakeDataTransfer({
    'mailspring-threads-data': JSON.stringify({ threadIds: [], accountIds: [] }),
  })), null);
  assert.equal(parseThreadsPayload(fakeDataTransfer({
    'mailspring-threads-data': JSON.stringify({ accountIds: ['a1'] }),
  })), null);
});

test('tolerates a missing/odd dataTransfer without throwing', () => {
  assert.equal(parseThreadsPayload(null), null);
  assert.equal(parseThreadsPayload({}), null);
  assert.equal(parseThreadsPayload({ getData: () => { throw new Error('denied'); } }), null);
});

test('ignores non-string ids that could poison a file path', () => {
  const dt = fakeDataTransfer({
    'mailspring-threads-data': JSON.stringify({ threadIds: ['t:1', 42, null, '../escape'], accountIds: ['a1'] }),
  });
  assert.deepEqual(parseThreadsPayload(dt).threadIds, ['t:1', '../escape']);
});
