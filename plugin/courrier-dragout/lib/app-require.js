'use strict';
const path = require('path');

// Resolve modules that live inside the Mailspring app bundle from a plugin that
// does NOT.
//
// Mailspring registers exactly one extra module path — src/app-env.js:35 does
// app-module-path.addPath(<resourcePath>/src/global) — which is why
// require('mailspring-exports') works from a user package. Everything else in the
// bundle, notably @electron/remote at <resourcePath>/node_modules/@electron/remote,
// is unreachable: Node's walk-up from
//   ~/Library/Application Support/Mailspring/packages/<pkg>/lib
// never visits the app's Resources directory.
//
// In-asar code such as internal_packages/message-list/lib/message-controls.js gets
// away with a bare require('@electron/remote') only because it is itself inside the
// bundle. A plugin copying that line throws MODULE_NOT_FOUND — and inside an event
// handler that failure is silent, which is how it hides.

let cache = new Map();
let resourcePathOverride;

function resourcePath() {
  if (resourcePathOverride !== undefined) return resourcePathOverride;
  try {
    // AppEnv is a renderer global in Mailspring (not a mailspring-exports member).
    const env = typeof AppEnv !== 'undefined' ? AppEnv : global.AppEnv;
    return env.getLoadSettings().resourcePath;
  } catch (_) {
    return null;
  }
}

function appModulePaths(root) {
  return [path.join(root, 'node_modules')];
}

// Returns null rather than throwing: callers run inside drag/DOM handlers where an
// exception would break Mailspring's own behaviour.
function appRequire(name) {
  if (cache.has(name)) return cache.get(name);
  let mod = null;
  try {
    const root = resourcePath();
    if (root) {
      mod = require(require.resolve(name, { paths: appModulePaths(root) }));
    }
  } catch (_) {
    mod = null;
  }
  cache.set(name, mod);
  return mod;
}

// Test seam.
function _reset(opts) {
  cache = new Map();
  resourcePathOverride = opts && 'resourcePath' in opts ? opts.resourcePath : undefined;
}

module.exports = { appRequire, appModulePaths, _reset };
