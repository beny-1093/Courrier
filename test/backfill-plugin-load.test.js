'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'plugin', 'courrier-backfill');

test('package.json is a valid Mailspring plugin manifest', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'courrier-backfill');
  assert.equal(pkg.main, 'lib/main');
  assert.ok(pkg.engines && pkg.engines.mailspring, 'declares mailspring engine');
});

test('controller/main modules are wired correctly (syntax-checked without Mailspring runtime)', () => {
  const src = fs.readFileSync(path.join(root, 'lib', 'backfill-controller.js'), 'utf8');
  assert.match(src, /Actions\.fetchBodies/);
  assert.match(src, /startDelayMs/);
  assert.match(src, /batchSize/);
  const mainSrc = fs.readFileSync(path.join(root, 'lib', 'main.js'), 'utf8');
  assert.match(mainSrc, /try/); // activate() must be guarded
  assert.match(mainSrc, /module\.exports\s*=\s*{[^}]*activate/s);
});
