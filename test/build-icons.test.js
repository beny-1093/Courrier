'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const script = path.join(repo, 'scripts', 'build-icons.sh');
const prep = path.join(repo, 'scripts', 'icon-prep.sh');
const out = path.join(repo, 'assets', 'build');

function px(file, prop) {
  const s = execFileSync('sips', ['-g', prop, file], { encoding: 'utf8' });
  return parseInt(s.match(new RegExp(`${prop}: (\\d+)`))[1], 10);
}
function inspect(file) {
  return JSON.parse(execFileSync('bash', [prep, '--inspect', file], { encoding: 'utf8' }));
}
const haveSwift = (() => {
  try { execFileSync('command', ['-v', 'swiftc'], { shell: '/bin/bash' }); return true; } catch (_) { return false; }
})();

test('build-icons.sh produces the app icns and correctly-sized prefs tab icons', { skip: !haveSwift }, () => {
  execFileSync('bash', [script], { encoding: 'utf8' });

  const icns = path.join(out, 'courrier.icns');
  assert.ok(fs.existsSync(icns), 'courrier.icns missing');
  assert.match(execFileSync('file', [icns], { encoding: 'utf8' }), /Mac OS X icon/i);

  // Prefs toolbar expects 40x40 @1x / 80x80 @2x (matches Mailspring's own tabs).
  const one = path.join(out, 'icon-preferences-storage@1x.png');
  const two = path.join(out, 'icon-preferences-storage@2x.png');
  assert.equal(px(one, 'pixelWidth'), 40);
  assert.equal(px(one, 'pixelHeight'), 40);
  assert.equal(px(two, 'pixelWidth'), 80);
  assert.equal(px(two, 'pixelHeight'), 80);
});

// The source art ships as an opaque black square. If that reaches the build
// outputs, the Dock shows a hard-cornered black box and the prefs toolbar shows a
// black tile — the exact "unpolished" symptom. Every built raster must be masked.
test('built prefs tab icons have transparent corners, not a black square', { skip: !haveSwift }, () => {
  execFileSync('bash', [script], { encoding: 'utf8' });
  for (const f of ['icon-preferences-storage@1x.png', 'icon-preferences-storage@2x.png']) {
    const i = inspect(path.join(out, f));
    assert.equal(i.hasAlpha, true, `${f} must have an alpha channel`);
    assert.ok(i.corners.every((c) => c.a < 32),
      `${f} corners must be (near-)transparent, got ${JSON.stringify(i.corners)}`);
    assert.equal(i.center.a, 255, `${f} centre glyph must be opaque`);
  }
});

test('the icns master raster is masked too (Dock icon is not a black square)', { skip: !haveSwift }, () => {
  execFileSync('bash', [script], { encoding: 'utf8' });
  const master = path.join(out, 'courrier-icon-master.png');
  assert.ok(fs.existsSync(master), 'expected a committed masked master raster');
  const i = inspect(master);
  assert.equal(i.hasAlpha, true);
  assert.ok(i.corners.every((c) => c.a < 32), `master corners must be transparent, got ${JSON.stringify(i.corners)}`);
  for (const side of ['top', 'bottom', 'left', 'right']) {
    assert.equal(i.edgeProbes[side], 255, `${side} edge of the app icon squircle was clipped`);
  }
});

test('build-icons.sh is idempotent (safe to rerun)', { skip: !haveSwift }, () => {
  execFileSync('bash', [script], { encoding: 'utf8' });
  execFileSync('bash', [script], { encoding: 'utf8' });
  assert.ok(fs.existsSync(path.join(out, 'courrier.icns')));
});

test('build-icons.sh picks up either .tiff or .png source art', { skip: !haveSwift }, () => {
  // The author exports from macOS Preview, which yields .tiff; earlier art was
  // .png. The build must not silently keep using a stale format.
  const logos = fs.readdirSync(path.join(repo, 'assets'))
    .filter((f) => /^courrier-logo\.(png|tiff|tif)$/i.test(f));
  assert.ok(logos.length >= 1, 'no courrier-logo source art found');
  const out2 = execFileSync('bash', [script], { encoding: 'utf8' });
  assert.match(out2, /courrier-logo\.(png|tiff|tif)/i, 'build should report which source art it used');
});
