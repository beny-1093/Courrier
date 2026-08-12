'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const prep = path.join(repo, 'scripts', 'icon-prep.sh');
const LOGO = path.join(repo, 'assets', 'courrier-logo.tiff');
const haveSrc = fs.existsSync(LOGO);
const haveSwift = (() => {
  try { execFileSync('command', ['-v', 'swiftc'], { shell: '/bin/bash' }); return true; } catch (_) { return false; }
})();
const can = haveSrc && haveSwift;

function inspect(file) {
  return JSON.parse(execFileSync('bash', [prep, '--inspect', file], { encoding: 'utf8' }));
}
function out(name) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-iconprep-')), name);
}

test('the source art is an opaque black-framed square (the problem being solved)', { skip: !can }, () => {
  const i = inspect(LOGO);
  assert.equal(i.hasAlpha, false, 'source has no alpha');
  assert.equal(i.corners.every((c) => c.a === 255), true, 'source corners are fully opaque');
  assert.ok(i.corners.every((c) => c.r < 40), 'source corners are near-black (the frame)');
});

test('prep makes the surround transparent while keeping the glyph opaque', { skip: !can }, () => {
  const dst = out('logo.png');
  execFileSync('bash', [prep, LOGO, dst, '--content-ratio', '0.82']);
  const i = inspect(dst);
  assert.equal(i.hasAlpha, true, 'output must carry an alpha channel');
  assert.equal(i.corners.every((c) => c.a === 0), true, `corners must be fully transparent, got ${JSON.stringify(i.corners)}`);
  assert.equal(i.center.a, 255, 'the glyph at the centre must stay opaque');
  assert.ok(i.center.r > 180, 'centre is the white glyph');
});

test('prep does not eat the dark squircle body (only the outer frame)', { skip: !can }, () => {
  const dst = out('logo2.png');
  execFileSync('bash', [prep, LOGO, dst, '--content-ratio', '0.82']);
  const i = inspect(dst);
  // The squircle body is near-black too (39,39,41 vs frame 13,13,14) — a naive
  // "remove all dark pixels" would delete the icon. It must survive.
  assert.ok(i.opaqueFraction > 0.4, `squircle body must remain, opaque fraction was ${i.opaqueFraction}`);
  assert.ok(i.opaqueFraction < 0.95, `frame must be gone, opaque fraction was ${i.opaqueFraction}`);
});

// Regression: a colour-threshold/flood-fill approach chews away the BOTTOM of the
// squircle, because the art's drop shadow there (luma ~18-26) is within ~8 of the
// frame colour (~10-13), and there are pure-black pixels inside the art. The mask
// must be GEOMETRIC, not colour-based. Every edge of the squircle must stay solid.
for (const [name, src] of [['logo', 'courrier-logo.tiff'], ['storage', 'storage-icon.tiff']]) {
  test(`prep keeps all four edges of the ${name} squircle opaque (no fill leak)`, { skip: !can }, () => {
    const dst = out(`${name}-edges.png`);
    execFileSync('bash', [prep, path.join(repo, 'assets', src), dst, '--content-ratio', '0.90']);
    const i = inspect(dst);
    for (const side of ['top', 'bottom', 'left', 'right']) {
      assert.equal(i.edgeProbes[side], 255,
        `${side} edge of the squircle was eaten (alpha ${i.edgeProbes[side]}); probes=${JSON.stringify(i.edgeProbes)}`);
    }
  });
}

test('prep yields antialiased, not hard-stepped, squircle corners', { skip: !can }, () => {
  const dst = out('aa.png');
  execFileSync('bash', [prep, LOGO, dst, '--size', '512', '--content-ratio', '0.90']);
  const i = inspect(dst);
  // A jagged/binary mask has ~no partially-transparent pixels; a properly
  // antialiased curve has a rim of them.
  assert.ok(i.partialAlphaCount > 200,
    `expected an antialiased rim, only ${i.partialAlphaCount} partial-alpha pixels`);
});

test('content-ratio controls how much of the canvas the art fills', { skip: !can }, () => {
  const tight = out('tight.png');
  const loose = out('loose.png');
  execFileSync('bash', [prep, LOGO, tight, '--content-ratio', '0.95']);
  execFileSync('bash', [prep, LOGO, loose, '--content-ratio', '0.60']);
  const t = inspect(tight);
  const l = inspect(loose);
  assert.ok(t.opaqueFraction > l.opaqueFraction,
    `higher content-ratio must fill more of the canvas (${t.opaqueFraction} vs ${l.opaqueFraction})`);
});

test('prep output is square and at the requested size', { skip: !can }, () => {
  const dst = out('sized.png');
  execFileSync('bash', [prep, LOGO, dst, '--size', '256']);
  const i = inspect(dst);
  assert.equal(i.width, 256);
  assert.equal(i.height, 256);
});

test('prep fails loudly on a missing source rather than emitting a broken icon', { skip: !haveSwift }, () => {
  assert.throws(() => execFileSync('bash', [prep, '/nope/missing.tiff', out('x.png')], { stdio: 'pipe' }));
});
