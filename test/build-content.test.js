'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildThreadContent } = require('../src/reindex/build-content');

const thread = {
  rowid: 7,
  id: 't:A',
  subject: 'Devis facture 2024',
  data: JSON.stringify({ folders: [{ path: 'INBOX', role: 'inbox' }], labels: [{ name: 'Clients' }] }),
};
const messages = [
  { id: 'm1', data: { from: [{ email: 'y@byconsulting.co', name: 'Yassine' }], to: [{ email: 'client@example.fr' }] }, body: '<p>hello world</p>' },
  { id: 'm2', data: { from: [{ email: 'y@byconsulting.co', name: 'Yassine' }] }, body: '<div>the secret pineapple codeword</div>' },
  { id: 'm3', data: { files: [{ filename: 'facture2024.pdf', contentType: 'application/pdf' }] }, body: null },
];

test('body includes extracted attachment text when present (Phase 3)', () => {
  const msgs = [{ id: 'm1', data: {}, body: '<p>hi</p>', attachmentText: 'PINEAPPLEWORD inside a pdf' }];
  const row = buildThreadContent(thread, msgs);
  assert.match(row.body, /hi/);
  assert.match(row.body, /PINEAPPLEWORD inside a pdf/);
});

test('preserves rowid and content_id from the thread', () => {
  const row = buildThreadContent(thread, messages);
  assert.equal(row.rowid, 7);
  assert.equal(row.content_id, 't:A');
  assert.equal(row.subject, 'Devis facture 2024');
});

test('body concatenates every message and appends attachment tokens', () => {
  const row = buildThreadContent(thread, messages);
  assert.match(row.body, /hello world/);
  assert.match(row.body, /pineapple/);          // deep-in-thread message
  assert.match(row.body, /facture2024\.pdf/);   // attachment filename
});

test('from_/to_ carry names and full email addresses, de-duplicated', () => {
  const row = buildThreadContent(thread, messages);
  assert.match(row.from_, /y@byconsulting\.co/);
  assert.match(row.to_, /client@example\.fr/);
  assert.equal(row.from_.match(/y@byconsulting\.co/g).length, 1); // deduped across m1+m2
});

test('categories come from thread folders and labels', () => {
  const row = buildThreadContent(thread, messages);
  assert.match(row.categories, /INBOX/);
  assert.match(row.categories, /Clients/);
});

test('malformed thread.data does not throw', () => {
  const row = buildThreadContent(Object.assign({}, thread, { data: 'not json' }), messages);
  assert.equal(row.categories, '');
});
