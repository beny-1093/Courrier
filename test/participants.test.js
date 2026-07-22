'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { extractParticipants, contactToTokens } = require('../src/reindex/participants');

test('contactToTokens keeps name and email; drops redundant name', () => {
  assert.equal(contactToTokens({ email: 'a@b.co', name: 'Al' }), 'Al a@b.co');
  assert.equal(contactToTokens({ email: 'a@b.co', name: 'a@b.co' }), 'a@b.co');
  assert.equal(contactToTokens({ email: 'a@b.co' }), 'a@b.co');
  assert.equal(contactToTokens({}), '');
});

test('from comes from data.from; to merges to+cc+bcc', () => {
  const data = {
    from: [{ email: 'y@byconsulting.co', name: 'Yassine' }],
    to: [{ email: 'client@example.fr', name: 'Le Client' }],
    cc: [{ email: 'boss@example.fr' }],
    bcc: [],
  };
  const { from, to } = extractParticipants(data);
  assert.deepEqual(from, ['Yassine y@byconsulting.co']);
  assert.deepEqual(to, ['Le Client client@example.fr', 'boss@example.fr']);
});

test('missing arrays are tolerated', () => {
  const { from, to } = extractParticipants({});
  assert.deepEqual(from, []);
  assert.deepEqual(to, []);
});
