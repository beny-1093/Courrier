#!/usr/bin/env node
'use strict';
// One-off diagnostic for the Phase 4 safety gate — see the "Safety gate" section of
// docs/superpowers/specs/2026-07-22-phase4-tiered-storage-design.md. Run offline
// (Mailspring quit, after `safe-db.sh backup`), then relaunch and observe.
//
// Usage:
//   node scripts/safety-gate-probe.js select    -- print + record the candidate, no mutation
//   node scripts/safety-gate-probe.js mutate    -- delete its MessageBody row + remove its attachment dir
//                                                   (a COPY of the attachment is held out first)
//   node scripts/safety-gate-probe.js check     -- report whether body/attachment reappeared
//   node scripts/safety-gate-probe.js restore   -- copy the held-out attachment back
//                                                   (the DB row is restored separately via `safe-db.sh rollback`)
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { findCandidate } = require('../src/reindex/find-refetch-candidate');

const DB = process.env.COURRIER_DB || path.join(process.env.HOME, 'Library/Application Support/Mailspring/edgehill.db');
const FILES_DIR = process.env.COURRIER_FILES_DIR || path.join(path.dirname(DB), 'files');
const REPO_DIR = path.join(__dirname, '..');
const STATE_FILE = path.join(REPO_DIR, '.backups', 'safety-gate-state.json');
const HOLDOUT_DIR = path.join(REPO_DIR, '.backups', 'safety-gate-holdout');

function loadState() {
  return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
}
function saveState(s) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
}

const cmd = process.argv[2];

if (cmd === 'select') {
  const c = findCandidate(DB, FILES_DIR);
  if (!c) {
    console.error('No candidate found (no message has both a downloaded body and an on-disk attachment).');
    process.exit(1);
  }
  saveState({ candidate: c });
  console.log(JSON.stringify(c, null, 2));
} else if (cmd === 'mutate') {
  const { candidate } = loadState();
  const db = new Database(DB); // must be offline — safe-db.sh backup already ran
  const bodyRow = db.prepare('SELECT value FROM MessageBody WHERE id = ?').get(candidate.id);
  if (!bodyRow) { console.error('Body already missing — candidate stale, re-run `select`.'); process.exit(1); }
  fs.mkdirSync(HOLDOUT_DIR, { recursive: true });
  const holdoutFile = path.join(HOLDOUT_DIR, path.basename(candidate.filePath));
  fs.copyFileSync(candidate.filePath, holdoutFile); // copy, not move — belt and suspenders alongside the DB tar backup
  const attachmentLeafDir = path.dirname(candidate.filePath);
  db.prepare('DELETE FROM MessageBody WHERE id = ?').run(candidate.id);
  fs.rmSync(attachmentLeafDir, { recursive: true, force: true });
  db.close();
  saveState({ candidate, bodyValueLength: bodyRow.value.length, holdoutFile, attachmentLeafDir });
  console.log('Mutated: body row deleted, attachment dir removed. Held-out copy at', holdoutFile);
} else if (cmd === 'check') {
  const state = loadState();
  const db = new Database(DB, { readonly: true });
  const bodyRow = db.prepare('SELECT value FROM MessageBody WHERE id = ?').get(state.candidate.id);
  db.close();
  console.log(JSON.stringify({
    bodyPresent: !!bodyRow,
    bodyMatchesOriginalLength: bodyRow ? bodyRow.value.length === state.bodyValueLength : false,
    attachmentPresent: fs.existsSync(state.candidate.filePath),
  }, null, 2));
} else if (cmd === 'restore') {
  const state = loadState();
  fs.mkdirSync(state.attachmentLeafDir, { recursive: true });
  fs.copyFileSync(state.holdoutFile, state.candidate.filePath);
  console.log('Attachment file restored at', state.candidate.filePath, '(DB row restored separately via safe-db.sh rollback)');
} else {
  console.error('usage: safety-gate-probe.js {select|mutate|check|restore}');
  process.exit(2);
}
