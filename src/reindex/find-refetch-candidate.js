'use strict';
const Database = require('better-sqlite3');
const { resolveFilePath } = require('./resolve-attachment');

// Picks the most recent message with a downloaded body AND an on-disk
// attachment — the safety-gate probe's test subject (see Phase 4 spec's
// "safety gate" section). Requiring both lets the probe null the body (the
// trigger mailsync's own re-fetch path checks) while observing whether the
// attachment file comes back too.
function findCandidate(dbPath, filesDir) {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.prepare(
      `SELECT m.id, m.threadId, m.date, m.data FROM Message m
       JOIN MessageBody mb ON mb.id = m.id
       WHERE mb.value IS NOT NULL
       ORDER BY m.date DESC`
    ).all();
    for (const r of rows) {
      let data;
      try { data = JSON.parse(r.data); } catch (_) { continue; }
      if (!Array.isArray(data.files)) continue;
      for (const f of data.files) {
        if (!f || !f.id) continue;
        const p = resolveFilePath(f.id, filesDir);
        if (p) {
          return { id: r.id, threadId: r.threadId, date: r.date, fileId: f.id, filename: f.filename, filePath: p };
        }
      }
    }
    return null;
  } finally {
    db.close();
  }
}

module.exports = { findCandidate };
