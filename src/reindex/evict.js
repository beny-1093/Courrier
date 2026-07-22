'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { listFilePaths } = require('./resolve-attachment');
const { extractText } = require('./extract-attachment');
const { stripHtml } = require('./strip-html');
const { ensureCacheSchema, getCachedText, setCachedText } = require('./text-cache');
const { computeUsage } = require('./storage-usage');

const DEFAULT_CAP_BYTES = 4 * 1024 * 1024 * 1024; // 4GB
const DEFAULT_BATCH_SIZE = 1000;

// Deletes the oldest messages' body + attachments (together — see the Phase 4
// design spec's safety-gate section on why body and attachments must go
// together) until estimated usage drops to the cap. Never deletes without
// first making sure the text cache holds a copy (see text-cache.js), so
// search stays complete. Offline-only: caller must ensure Mailspring is quit
// (mirrors reindex.js; wire through safe-db.sh-style quit/backup/rollback).
//
// Candidates use a LEFT JOIN on MessageBody so a message whose body is already
// gone but whose attachment files survived (crash between the body-delete
// transaction and file removal, or a legitimately attachment-only message)
// is still evictable — otherwise such bytes would be counted by computeUsage
// forever but never freeable, silently over-evicting other mail.
function evict(dbPath, options) {
  const opts = options || {};
  const capBytes = opts.capBytes != null ? opts.capBytes : DEFAULT_CAP_BYTES;
  const dryRun = opts.dryRun !== false; // default true
  const filesDir = opts.filesDir || path.join(path.dirname(dbPath), 'files');
  const batchSize = opts.batchSize != null ? opts.batchSize : DEFAULT_BATCH_SIZE;

  // A NaN cap (e.g. a COURRIER_CAP_BYTES=4GB typo) makes every "freed enough?"
  // comparison false and would evict the entire mailbox — fail loudly instead.
  if (typeof capBytes !== 'number' || !Number.isFinite(capBytes) || capBytes < 0) {
    throw new Error(`invalid capBytes: ${capBytes} (must be a finite number >= 0)`);
  }
  if (typeof batchSize !== 'number' || !Number.isFinite(batchSize) || batchSize < 1) {
    throw new Error(`invalid batchSize: ${batchSize} (must be a finite number >= 1)`);
  }

  const usageBefore = computeUsage(dbPath, filesDir);
  const stats = {
    dryRun, capBytes, usageBeforeBytes: usageBefore.totalBytes,
    victims: 0, bodyBytesFreed: 0, attachmentBytesFreed: 0, totalBytesFreed: 0,
    rmFailures: 0, usageAfterBytes: usageBefore.totalBytes, capReached: usageBefore.totalBytes <= capBytes,
  };
  if (stats.capReached) return stats;

  // ---- Planning pass (read-only): walk oldest-first until enough is freed ----
  const planDb = new Database(dbPath, { readonly: true });
  const victims = [];
  let plannedFreed = 0;
  try {
    const batchStmt = planDb.prepare(
      `SELECT m.id, m.date, m.data, mb.value bodyValue,
              CASE WHEN mb.value IS NULL THEN 0 ELSE LENGTH(CAST(mb.value AS BLOB)) END bodyBytes
       FROM Message m LEFT JOIN MessageBody mb ON mb.id = m.id
       ORDER BY m.date ASC LIMIT ? OFFSET ?`
    );
    let offset = 0;
    outer: for (;;) {
      const batch = batchStmt.all(batchSize, offset);
      if (batch.length === 0) break;
      offset += batch.length;
      for (const c of batch) {
        if (usageBefore.totalBytes - plannedFreed <= capBytes) break outer;

        let data = {};
        try { data = JSON.parse(c.data); } catch (_) { data = {}; }

        let attachmentBytes = 0;
        const attachments = [];
        if (Array.isArray(data.files)) {
          for (const f of data.files) {
            if (!f || !f.id) continue;
            // Size every file in the leaf dir — the apply pass removes the
            // whole dir, so the plan must account for the same set of bytes.
            for (const p of listFilePaths(f.id, filesDir)) {
              let sz = 0;
              try { sz = fs.statSync(p).size; } catch (_) { sz = 0; }
              attachmentBytes += sz;
              attachments.push({ fileId: f.id, filename: f.filename || null, path: p, bytes: sz });
            }
          }
        }

        if (c.bodyBytes === 0 && attachmentBytes === 0) continue; // nothing reclaimable here
        victims.push({ id: c.id, bodyValue: c.bodyValue, bodyBytes: c.bodyBytes, attachments, attachmentBytes });
        plannedFreed += c.bodyBytes + attachmentBytes;
      }
    }
  } finally {
    planDb.close();
  }

  stats.victims = victims.length;
  stats.bodyBytesFreed = victims.reduce((a, v) => a + v.bodyBytes, 0);
  stats.attachmentBytesFreed = victims.reduce((a, v) => a + v.attachmentBytes, 0);
  stats.totalBytesFreed = stats.bodyBytesFreed + stats.attachmentBytesFreed;
  stats.capReached = usageBefore.totalBytes - plannedFreed <= capBytes;

  // ---- Dry run stops here: zero writes, DB byte-identical ----
  if (dryRun || victims.length === 0) return stats;

  // ---- Apply pass: cache text, then delete (DB first, then files) ----
  const db = new Database(dbPath);
  try {
    db.pragma('busy_timeout = 5000');
    ensureCacheSchema(db);

    for (const v of victims) {
      if (v.bodyValue != null && !getCachedText(db, v.id, 'body')) {
        setCachedText(db, v.id, 'body', stripHtml(v.bodyValue));
      }
      for (const a of v.attachments) {
        if (a.filename && !getCachedText(db, a.fileId, 'attachment')) {
          const txt = extractText(a.path, a.filename, { maxBytes: 32768 });
          if (txt) setCachedText(db, a.fileId, 'attachment', txt);
        }
      }
    }

    const delBody = db.prepare('DELETE FROM MessageBody WHERE id = ?');
    db.transaction(() => { for (const v of victims) if (v.bodyValue != null) delBody.run(v.id); })();

    // Filesystem deletion is not transactional with the DB write, but the DB
    // write (nulling the body) happens first and is what matters: a leftover
    // attachment file is merely wasted disk (and the LEFT JOIN candidate query
    // above sweeps it up on the next run), never a dangling reference.
    let attachmentBytesActuallyFreed = 0;
    for (const v of victims) {
      for (const a of v.attachments) {
        const dir = path.dirname(a.path);
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* checked below */ }
        if (fs.existsSync(a.path)) {
          stats.rmFailures += 1;
          console.error(`[evict] WARNING: failed to remove attachment ${a.path} — will be retried next run`);
        } else {
          attachmentBytesActuallyFreed += a.bytes;
        }
      }
    }
    stats.attachmentBytesFreed = attachmentBytesActuallyFreed;
    stats.totalBytesFreed = stats.bodyBytesFreed + stats.attachmentBytesFreed;
  } finally {
    db.close();
  }

  const usageAfter = computeUsage(dbPath, filesDir); // re-measured, never assumed
  stats.usageAfterBytes = usageAfter.totalBytes;
  stats.capReached = usageAfter.totalBytes <= capBytes;
  return stats;
}

module.exports = { evict, DEFAULT_CAP_BYTES };
