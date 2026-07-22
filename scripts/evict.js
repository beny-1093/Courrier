#!/usr/bin/env node
'use strict';
const path = require('node:path');
const os = require('node:os');
const { evict, DEFAULT_CAP_BYTES } = require('../src/reindex/evict');
const { readConfiguredCapBytes } = require('../src/reindex/read-storage-config');

const DEFAULT_DB = path.join(
  os.homedir(), 'Library', 'Application Support', 'Mailspring', 'edgehill.db'
);
// Same guard as reindex.js: a bare invocation with no explicit path would hit the
// live DB with no backup and Mailspring possibly still writing — refuse that.
const explicitPath = process.argv[2] || process.env.COURRIER_DB;
const dbPath = explicitPath || DEFAULT_DB;

if (!explicitPath && process.env.COURRIER_ALLOW_LIVE !== '1') {
  console.error('[evict] Refusing to evict against the live Mailspring DB directly (no backup, Mailspring may be running).');
  console.error('[evict] Run it safely:   ./scripts/evict.sh            (dry run, quits Mailspring + backs up first)');
  console.error('[evict] Or:              ./scripts/evict.sh --apply    (actually deletes)');
  console.error('[evict] Or pass an explicit DB path, or set COURRIER_ALLOW_LIVE=1 to override.');
  process.exit(2);
}

// Precedence: explicit env override (tests, manual runs) > the cap the
// courrier-storage preferences plugin (Phase 4 step 4) persists in Mailspring's
// config.json > the 4GB default. This lets the nightly launchd job honor a
// cap change from the UI without regenerating the plist.
const configPath = process.env.COURRIER_CONFIG || path.join(path.dirname(dbPath), 'config.json');
const capBytes = process.env.COURRIER_CAP_BYTES
  ? Number(process.env.COURRIER_CAP_BYTES)
  : (readConfiguredCapBytes(configPath) || DEFAULT_CAP_BYTES);
const filesDir = process.env.COURRIER_FILES_DIR || undefined;
const dryRun = process.env.COURRIER_EVICT_APPLY !== '1'; // default true (dry-run)

try {
  const stats = evict(dbPath, { capBytes, filesDir, dryRun });
  console.log('[evict]', JSON.stringify(stats));
} catch (e) {
  // Structured failure so evict.sh's captured output is diagnosable.
  console.error('[evict] ERROR:', e && e.message ? e.message : e);
  process.exit(1);
}
