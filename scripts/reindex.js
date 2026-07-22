#!/usr/bin/env node
'use strict';
const path = require('node:path');
const os = require('node:os');
const { reindex } = require('../src/reindex/reindex');
const { verify } = require('../src/reindex/verify');

const DEFAULT_DB = path.join(
  os.homedir(), 'Library', 'Application Support', 'Mailspring', 'edgehill.db'
);
const dbPath = process.argv[2] || process.env.COURRIER_DB || DEFAULT_DB;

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
