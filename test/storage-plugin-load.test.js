'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'plugin', 'courrier-storage');

test('package.json is a valid Mailspring plugin manifest', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'courrier-storage');
  assert.equal(pkg.main, 'lib/main');
  assert.ok(pkg.engines && pkg.engines.mailspring, 'declares mailspring engine');
});

test('main.js registers a preferences tab and exports a capMB config schema', () => {
  const src = fs.readFileSync(path.join(root, 'lib', 'main.js'), 'utf8');
  assert.match(src, /PreferencesUIStore/);
  assert.match(src, /registerPreferencesTab/);
  assert.match(src, /unregisterPreferencesTab/);
  assert.match(src, /capMB/);
  assert.match(src, /try/); // activate() must be guarded — a plugin fault must never crash Mailspring
  assert.match(src, /module\.exports\s*=\s*{[^}]*activate/s);
});

test('storage-tab renders without JSX (plain React.createElement, loadable without a build step)', () => {
  const src = fs.readFileSync(path.join(root, 'lib', 'storage-tab.js'), 'utf8');
  assert.match(src, /React\.createElement|createElement\(/);
  assert.doesNotMatch(src, /<[A-Za-z]+[^=>]*>/, 'no JSX — Mailspring loads plain JS most reliably');
  assert.match(src, /courrier-storage\.capMB/); // reads/writes the namespaced config key
  assert.match(src, /Evict now/i);
});

test('pure modules load in plain node (no mailspring-exports at module top level)', () => {
  assert.doesNotThrow(() => require('../plugin/courrier-storage/lib/usage'));
  assert.doesNotThrow(() => require('../plugin/courrier-storage/lib/evict-now'));
});
