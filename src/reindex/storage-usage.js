'use strict';
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { listFilePaths } = require('./resolve-attachment');

// Reclaimable-bytes accounting: body text lives in MessageBody.value, attachment
// bytes are read authoritatively off disk (not the File.data JSON's logical
// "size" field) because eviction only frees what's actually on disk.
//
// NB: this measures LOGICAL reclaimable bytes, not the physical footprint.
// Deleting MessageBody rows leaves edgehill.db the same size (SQLite frees
// pages internally; no VACUUM), and DB/FTS/WAL/header overhead is excluded.
// That's fine for the cap's purpose — attachments dominate (hundreds of MB vs
// ~14MB of bodies) and ARE physically freed — but a `du` of the profile dir
// will read higher than usage reported here.
function computeUsage(dbPath, filesDir) {
  const db = new Database(dbPath, { readonly: true });
  try {
    const byAccount = new Map();
    const bump = (accountId, key, bytes) => {
      if (!accountId) return;
      const acc = byAccount.get(accountId) || { bodyBytes: 0, attachmentBytes: 0 };
      acc[key] += bytes;
      byAccount.set(accountId, acc);
    };

    let bodyBytes = 0;
    for (const r of db.prepare(
      `SELECT m.accountId accountId, LENGTH(CAST(mb.value AS BLOB)) bytes
       FROM MessageBody mb JOIN Message m ON m.id = mb.id WHERE mb.value IS NOT NULL`
    ).all()) {
      bodyBytes += r.bytes;
      bump(r.accountId, 'bodyBytes', r.bytes);
    }

    let attachmentBytes = 0;
    for (const r of db.prepare('SELECT id, accountId FROM File').all()) {
      // Sum every file in the leaf dir — eviction removes the whole dir, so
      // accounting must cover the same set or reclaimable bytes are undercounted.
      for (const p of listFilePaths(r.id, filesDir)) {
        let bytes;
        try { bytes = fs.statSync(p).size; } catch (_) { continue; }
        attachmentBytes += bytes;
        bump(r.accountId, 'attachmentBytes', bytes);
      }
    }

    const result = { bodyBytes, attachmentBytes, totalBytes: bodyBytes + attachmentBytes, byAccount: {} };
    for (const [accountId, v] of byAccount) {
      result.byAccount[accountId] = { bodyBytes: v.bodyBytes, attachmentBytes: v.attachmentBytes, totalBytes: v.bodyBytes + v.attachmentBytes };
    }
    return result;
  } finally {
    db.close();
  }
}

module.exports = { computeUsage };
