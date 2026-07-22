'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { stripHtml } = require('../src/reindex/strip-html');

test('returns empty string for null/empty', () => {
  assert.equal(stripHtml(null), '');
  assert.equal(stripHtml(''), '');
});

test('removes tags but keeps word text', () => {
  assert.equal(stripHtml('<div>the secret <b>pineapple</b> codeword</div>'),
    'the secret pineapple codeword');
});

test('drops script and style content entirely', () => {
  assert.equal(stripHtml('<style>.x{color:red}</style><p>hi</p><script>alert(1)</script>'), 'hi');
});

test('decodes common and numeric entities', () => {
  assert.equal(stripHtml('caf&#233; &amp; th&eacute;&nbsp;time'), 'café & thé time');
});

test('inserts a space at block boundaries so words do not merge', () => {
  assert.equal(stripHtml('<p>foo</p><p>bar</p>'), 'foo bar');
});

test('strips HTML comments including a > inside and MSO conditionals', () => {
  assert.equal(stripHtml('<p>hello</p><!-- a comment with > inside --> <p>world</p>'), 'hello world');
  assert.equal(stripHtml('<!--[if gte mso 9]><xml>junk</xml><![endif]-->real text'), 'real text');
});

test('inline tags do not split words (Outlook-style markup)', () => {
  assert.equal(stripHtml('wo<span>rd</span>hi'), 'wordhi');
  assert.equal(stripHtml('<span>He</span><span>llo</span> <span>Wor</span><span>ld</span>'), 'Hello World');
});

test('block tags still separate adjacent text', () => {
  assert.equal(stripHtml('<td>a</td><td>b</td>'), 'a b');
});
