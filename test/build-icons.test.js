'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const script = path.join(repo, 'scripts', 'build-icons.sh');
const out = path.join(repo, 'assets', 'build');

function px(file, prop) {
  const s = execFileSync('sips', ['-g', prop, file], { encoding: 'utf8' });
  return parseInt(s.match(new RegExp(`${prop}: (\\d+)`))[1], 10);
}

test('build-icons.sh produces the app icns and correctly-sized prefs tab icons', () => {
  execFileSync('bash', [script], { encoding: 'utf8' });

  const icns = path.join(out, 'courrier.icns');
  assert.ok(fs.existsSync(icns), 'courrier.icns missing');
  const type = execFileSync('file', [icns], { encoding: 'utf8' });
  assert.match(type, /Mac OS X icon/i);

  // Prefs toolbar expects 40x40 @1x / 80x80 @2x (matches Mailspring's own tabs).
  const one = path.join(out, 'icon-preferences-storage@1x.png');
  const two = path.join(out, 'icon-preferences-storage@2x.png');
  assert.equal(px(one, 'pixelWidth'), 40);
  assert.equal(px(one, 'pixelHeight'), 40);
  assert.equal(px(two, 'pixelWidth'), 80);
  assert.equal(px(two, 'pixelHeight'), 80);
});

test('build-icons.sh is idempotent (safe to rerun)', () => {
  execFileSync('bash', [script], { encoding: 'utf8' });
  execFileSync('bash', [script], { encoding: 'utf8' });
  assert.ok(fs.existsSync(path.join(out, 'courrier.icns')));
});
