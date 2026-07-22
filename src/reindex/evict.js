'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { resolveFilePath } = require('./resolve-attachment');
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
function evict(dbPath, options) {
  const opts = options || {};
  const capBytes = opts.capBytes != null ? opts.capBytes : DEFAULT_CAP_BYTES;
  const dryRun = opts.dryRun !== false; // default true
  const filesDir = opts.filesDir || path.join(path.dirname(dbPath), 'files');
  const batchSize = opts.batchSize || DEFAULT_BATCH_SIZE;

  const usageBefore = computeUsage(dbPath, filesDir);
  const stats = {
    dryRun, capBytes, usageBeforeBytes: usageBefore.totalBytes,
    victims: 0, bodyBytesFreed: 0, attachmentBytesFreed: 0, totalBytesFreed: 0,
    usageAfterBytes: usageBefore.totalBytes,
  };
  if (usageBefore.totalBytes <= capBytes) return stats;

  const db = new Database(dbPath);
  try {
    db.pragma('busy_timeout = 5000');
    ensureCacheSchema(db);

    const candidates = db.prepare(
      `SELECT m.id, m.date, m.data, LENGTH(CAST(mb.value AS BLOB)) bodyBytes, mb.value bodyValue
       FROM Message m JOIN MessageBody mb ON mb.id = m.id
       WHERE mb.value IS NOT NULL
       ORDER BY m.date ASC LIMIT ?`
    ).all(batchSize);

    let freed = 0;
    const victims = [];
    for (const c of candidates) {
      if (usageBefore.totalBytes - freed <= capBytes) break;

      let data = {};
      try { data = JSON.parse(c.data); } catch (_) { data = {}; }

      if (!getCachedText(db, c.id, 'body')) {
        setCachedText(db, c.id, 'body', stripHtml(c.bodyValue));
      }

      let attachmentBytes = 0;
      const attachmentPaths = [];
      if (Array.isArray(data.files)) {
        for (const f of data.files) {
          if (!f || !f.id) continue;
          const p = resolveFilePath(f.id, filesDir);
          if (!p) continue;
          if (!getCachedText(db, f.id, 'attachment') && f.filename) {
            const txt = extractText(p, f.filename, { maxBytes: 32768 });
            if (txt) setCachedText(db, f.id, 'attachment', txt);
          }
          let sz = 0;
          try { sz = fs.statSync(p).size; } catch (_) { sz = 0; }
          attachmentBytes += sz;
          attachmentPaths.push(p);
        }
      }

      victims.push({ id: c.id, bodyBytes: c.bodyBytes, attachmentBytes, attachmentPaths });
      freed += c.bodyBytes + attachmentBytes;
    }

    stats.victims = victims.length;
    stats.bodyBytesFreed = victims.reduce((a, v) => a + v.bodyBytes, 0);
    stats.attachmentBytesFreed = victims.reduce((a, v) => a + v.attachmentBytes, 0);
    stats.totalBytesFreed = stats.bodyBytesFreed + stats.attachmentBytesFreed;

    if (!dryRun && victims.length > 0) {
      const delBody = db.prepare('DELETE FROM MessageBody WHERE id = ?');
      db.transaction(() => { for (const v of victims) delBody.run(v.id); })();
      // Filesystem deletion is not transactional with the DB write, but the DB
      // write (nulling the body) is what happens first and is what matters:
      // a leftover attachment file with no body is merely wasted disk, never
      // a dangling reference (open still re-fetches the file via mailsync).
      for (const v of victims) {
        for (const p of v.attachmentPaths) {
          try { fs.rmSync(path.dirname(p), { recursive: true, force: true }); } catch (_) { /* best-effort */ }
        }
      }
      stats.usageAfterBytes = usageBefore.totalBytes - stats.totalBytesFreed;
    }

    return stats;
  } finally {
    db.close();
  }
}

module.exports = { evict, DEFAULT_CAP_BYTES };
