#!/usr/bin/env node
'use strict';
const path = require('node:path');
const os = require('node:os');
const { reindex } = require('../src/reindex/reindex');
const { verify } = require('../src/reindex/verify');

const DEFAULT_DB = path.join(
  os.homedir(), 'Library', 'Application Support', 'Mailspring', 'edgehill.db'
);
// An explicit path (argv or COURRIER_DB) is how safe-db.sh invokes this after it
// has quit Mailspring and taken a backup. A *bare* invocation falls back to the
// live DB with no backup and Mailspring possibly still writing — refuse that
// unless the caller explicitly opts in.
const explicitPath = process.argv[2] || process.env.COURRIER_DB;
const dbPath = explicitPath || DEFAULT_DB;

if (!explicitPath && process.env.COURRIER_ALLOW_LIVE !== '1') {
  console.error('[reindex] Refusing to reindex the live Mailspring DB directly (no backup, Mailspring may be running).');
  console.error('[reindex] Run it safely:   ./scripts/safe-db.sh reindex   (quits Mailspring + backs up first)');
  console.error('[reindex] Or pass an explicit DB path, or set COURRIER_ALLOW_LIVE=1 to override.');
  process.exit(2);
}

try {
  const stats = reindex(dbPath);
  console.log('[reindex]', JSON.stringify(stats));

  const result = verify(dbPath, []);
  console.log('[verify]', JSON.stringify({
    ok: result.ok, integrity: result.integrity,
    tsCount: result.tsCount, thCount: result.thCount, linked: result.linked,
  }));

  if (!result.ok) {
    console.error('[reindex] VERIFICATION FAILED');
    process.exit(1);
  }
} catch (e) {
  // Structured failure so safe-db.sh's captured output is diagnosable
  // (e.g. SQLITE_BUSY when Mailspring still holds the DB, missing file, etc.).
  console.error('[reindex] ERROR:', e && e.message ? e.message : e);
  process.exit(1);
}
