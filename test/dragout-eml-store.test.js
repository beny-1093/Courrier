'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../plugin/courrier-dragout/lib/eml-store');

function tmpStore() {
  return createStore({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-dragout-')) });
}

test('staging and final paths live under the store root and never escape it', () => {
  const s = tmpStore();
  assert.ok(s.stagePath('m1').startsWith(s.root), 'stage path escaped the root');
  assert.ok(s.finalPath('Report.eml').startsWith(s.root), 'final path escaped the root');
  // A hostile id must not traverse: mailsync writes wherever we point it.
  const evil = s.stagePath('../../../../etc/passwd');
  assert.ok(evil.startsWith(s.root), `traversal escaped the root: ${evil}`);
  const evil2 = s.finalPath('../../escape.eml');
  assert.ok(evil2.startsWith(s.root), `traversal escaped the root: ${evil2}`);
});

test('promote refuses a missing file (task never ran)', () => {
  const s = tmpStore();
  assert.throws(() => s.promote(s.stagePath('m1'), 'A.eml'), /empty|missing/i);
});

test('promote refuses a 0-byte file (task failed / offline) so Finder never gets an empty .eml', () => {
  const s = tmpStore();
  const stage = s.stagePath('m1');
  fs.writeFileSync(stage, '');
  assert.throws(() => s.promote(stage, 'A.eml'), /empty|missing/i);
  assert.ok(!fs.existsSync(s.finalPath('A.eml')), 'must not publish an empty file');
});

test('promote publishes a real file and returns its path', () => {
  const s = tmpStore();
  const stage = s.stagePath('m1');
  fs.writeFileSync(stage, 'From: a@example.com\r\nSubject: hi\r\n\r\nbody');
  const out = s.promote(stage, 'Hi.eml');
  assert.equal(out, s.finalPath('Hi.eml'));
  assert.ok(fs.existsSync(out));
  assert.match(fs.readFileSync(out, 'utf8'), /Subject: hi/);
  assert.ok(!fs.existsSync(stage), 'staging file should be consumed by the rename');
});

test('promote disambiguates rather than clobbering an existing drop', () => {
  const s = tmpStore();
  for (const body of ['one', 'two']) {
    const stage = s.stagePath(`m-${body}`);
    fs.writeFileSync(stage, body);
    s.promote(stage, 'Same.eml');
  }
  const names = fs.readdirSync(s.root).filter((f) => f.endsWith('.eml')).sort();
  assert.deepEqual(names, ['Same (2).eml', 'Same.eml']);
});

test('sweep deletes files older than the cutoff but keeps fresh ones', () => {
  const s = tmpStore();
  const stale = s.finalPath('Old.eml');
  const fresh = s.finalPath('New.eml');
  fs.writeFileSync(stale, 'x');
  fs.writeFileSync(fresh, 'x');
  const longAgo = Date.now() - 60 * 60 * 1000;
  fs.utimesSync(stale, longAgo / 1000, longAgo / 1000);

  s.sweep(30 * 60 * 1000);
  assert.ok(!fs.existsSync(stale), 'stale file should be swept');
  assert.ok(fs.existsSync(fresh), 'fresh file must survive — a drop may still be in flight');
});

test('sweep never throws on a missing root or a locked file', () => {
  const s = createStore({ root: path.join(os.tmpdir(), 'courrier-dragout-does-not-exist-xyz') });
  assert.doesNotThrow(() => s.sweep(1000));
});

test('the store root is private to this user (email content lives here)', () => {
  const s = tmpStore();
  const mode = fs.statSync(s.root).mode & 0o777;
  assert.equal(mode & 0o077, 0, `store root is group/other accessible: ${mode.toString(8)}`);
});
