'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { attachmentDir, resolveFilePath } = require('../src/reindex/resolve-attachment');

test('attachmentDir mirrors Mailspring: lowercase, 2/2/full', () => {
  assert.equal(attachmentDir('U6sEUk5Z'), path.join('u6', 'se', 'u6seuk5z'));
  assert.equal(attachmentDir('ab'), null); // too short
  assert.equal(attachmentDir(''), null);
});

test('resolveFilePath finds the single file in the attachment dir', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-files-'));
  const id = 'AbCdEf123';
  const dir = path.join(root, 'ab', 'cd', 'abcdef123');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'report.pdf'), 'x');
  assert.equal(resolveFilePath(id, root), path.join(dir, 'report.pdf'));
  assert.equal(resolveFilePath('ZZnope99', root), null); // dir absent
  assert.equal(resolveFilePath('AbCdEf123', null), null); // no filesDir
});
