'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { appRequire, appModulePaths, _reset } = require('../plugin/courrier-dragout/lib/app-require');

// Mailspring registers exactly ONE extra module path (src/app-env.js:35,
// app-module-path.addPath(<resourcePath>/src/global)). A plugin installed under
// ~/Library/Application Support/Mailspring/packages/... therefore CANNOT resolve
// @electron/remote by Node's normal walk-up — it lives at
// <resourcePath>/node_modules/@electron/remote. Bare require() from a plugin
// throws MODULE_NOT_FOUND at runtime, which is silent inside an event handler.
// Everything here exists to make that resolution explicit and testable.

function fakeResourcePath() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-apreq-'));
  const mod = path.join(root, 'node_modules', 'pretend-remote');
  fs.mkdirSync(mod, { recursive: true });
  fs.writeFileSync(path.join(mod, 'package.json'), JSON.stringify({ name: 'pretend-remote', main: 'index.js' }));
  fs.writeFileSync(path.join(mod, 'index.js'), 'module.exports = { marker: "resolved-from-app" };');
  return root;
}

test('appModulePaths points at the app bundle node_modules, not the plugin dir', () => {
  const paths = appModulePaths('/Apps/Mailspring.app/Contents/Resources/app.asar');
  assert.ok(paths.includes(path.join('/Apps/Mailspring.app/Contents/Resources/app.asar', 'node_modules')),
    `expected the app node_modules in ${JSON.stringify(paths)}`);
});

test('appRequire resolves a module that plain require() cannot see', () => {
  const root = fakeResourcePath();
  _reset({ resourcePath: root });
  assert.throws(() => require('pretend-remote'), /Cannot find module/);
  assert.deepEqual(appRequire('pretend-remote'), { marker: 'resolved-from-app' });
});

test('appRequire memoises so a drag handler does not re-resolve on every event', () => {
  const root = fakeResourcePath();
  _reset({ resourcePath: root });
  assert.strictEqual(appRequire('pretend-remote'), appRequire('pretend-remote'));
});

test('appRequire returns null instead of throwing when the module is genuinely absent', () => {
  // A throw inside dragstart would break Mailspring's own drag-to-folder.
  _reset({ resourcePath: fakeResourcePath() });
  assert.equal(appRequire('module-that-does-not-exist-xyz'), null);
});

test('appRequire returns null when the app context is unavailable (plain node / tests)', () => {
  _reset({ resourcePath: null });
  assert.equal(appRequire('pretend-remote'), null);
});
