'use strict';
const fs = require('node:fs');

// Reads the storage cap the courrier-storage preferences plugin persists
// (config.json["*"]["courrier-storage"].capMB), so evict.js's nightly launchd
// run picks up a cap change from the UI without regenerating the plist.
// Returns bytes, or null if unset/invalid (caller falls back to a default).
function readConfiguredCapBytes(configPath) {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (_) {
    return null;
  }
  const capMB = cfg && cfg['*'] && cfg['*']['courrier-storage'] && cfg['*']['courrier-storage'].capMB;
  if (typeof capMB === 'number' && capMB > 0) return capMB * 1024 * 1024;
  return null;
}

module.exports = { readConfiguredCapBytes };
