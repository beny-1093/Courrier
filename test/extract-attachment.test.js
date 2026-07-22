'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { extForName, extractorFor, extractText } = require('../src/reindex/extract-attachment');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-att-'));

test('extForName / extractorFor pick by extension; images & archives skipped', () => {
  assert.equal(extForName('A.PDF'), 'pdf');
  assert.equal(extractorFor('a.pdf'), 'pdf');
  assert.equal(extractorFor('a.docx'), 'office');
  assert.equal(extractorFor('a.xlsx'), 'office-xml');
  assert.equal(extractorFor('a.txt'), 'text');
  assert.equal(extractorFor('a.png'), null);
  assert.equal(extractorFor('a.zip'), null);
  assert.equal(extractorFor('noext'), null);
});

test('extractText reads text files and caps size', () => {
  const d = tmp();
  const f = path.join(d, 'note.txt');
  fs.writeFileSync(f, '  the secret   pineapple\ncodeword  ');
  assert.equal(extractText(f, 'note.txt'), 'the secret pineapple codeword'); // whitespace-collapsed
  fs.writeFileSync(f, 'x'.repeat(100000));
  assert.equal(extractText(f, 'note.txt', { maxBytes: 100 }).length, 100);
});

test('extractText is best-effort — returns empty, never throws', () => {
  assert.equal(extractText('/no/such/file.txt', 'file.txt'), '');
  assert.equal(extractText('/tmp/whatever.png', 'whatever.png'), ''); // unknown type
  assert.equal(extractText(null, null), '');
});
