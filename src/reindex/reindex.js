'use strict';
const path = require('node:path');
const Database = require('better-sqlite3');
const { buildThreadContent } = require('./build-content');
const { resolveFilePath } = require('./resolve-attachment');
const { extractText } = require('./extract-attachment');
const { stripHtml } = require('./strip-html');
const { ensureCacheSchema, getCachedText, setCachedText } = require('./text-cache');

const FTS_TOKENIZER = 'porter unicode61 remove_diacritics 2';

function reindex(dbPath, options) {
  const opts = options || {};
  const tokenizer = opts.tokenizer || FTS_TOKENIZER;
  // Attachment-content extraction is on by default; files/ sits beside edgehill.db.
  const extractAttachments = opts.extractAttachments !== false;
  const filesDir = opts.filesDir || path.join(path.dirname(dbPath), 'files');
  const db = new Database(dbPath);
  try {
    db.pragma('busy_timeout = 5000');
    ensureCacheSchema(db);

    const threads = db.prepare('SELECT rowid, id, subject, data FROM Thread').all();
    const msgStmt = db.prepare('SELECT id, data FROM Message WHERE threadId = ? ORDER BY date ASC');
    const bodyStmt = db.prepare('SELECT value FROM MessageBody WHERE id = ?');

    const stats = {
      threads: threads.length, rows: 0, messagesSeen: 0, missingBodies: 0,
      attachmentsIndexed: 0, bodiesFromCache: 0, attachmentsFromCache: 0,
    };

    const rebuild = db.transaction(() => {
      db.exec('DROP TABLE IF EXISTS ThreadSearch');
      db.exec(
        `CREATE VIRTUAL TABLE ThreadSearch USING fts5(` +
        `tokenize = '${tokenizer}', content_id UNINDEXED, subject, to_, from_, categories, body)`
      );
      const ins = db.prepare(
        'INSERT INTO ThreadSearch(rowid, content_id, subject, to_, from_, categories, body) ' +
        'VALUES(@rowid, @content_id, @subject, @to_, @from_, @categories, @body)'
      );

      for (const t of threads) {
        const messages = msgStmt.all(t.id).map((r) => {
          stats.messagesSeen += 1;
          let data = {};
          try { data = JSON.parse(r.data); } catch (_) { data = {}; }
          const bodyRow = bodyStmt.get(r.id);
          let body;
          if (bodyRow) {
            setCachedText(db, r.id, 'body', stripHtml(bodyRow.value));
            body = bodyRow.value;
          } else {
            stats.missingBodies += 1;
            const cached = getCachedText(db, r.id, 'body');
            if (cached) stats.bodiesFromCache += 1;
            body = cached; // already-stripped text, or null; stripHtml() is a no-op on plain text
          }

          // Extract text from document attachments (best-effort, offline), falling
          // back to a prior extraction cached before the file was evicted.
          let attachmentText = '';
          if (extractAttachments && Array.isArray(data.files)) {
            const parts = [];
            for (const f of data.files) {
              if (!f || !f.id || !f.filename) continue;
              const p = resolveFilePath(f.id, filesDir);
              if (p) {
                const txt = extractText(p, f.filename, { maxBytes: 32768 });
                if (txt) {
                  parts.push(txt);
                  stats.attachmentsIndexed += 1;
                  setCachedText(db, f.id, 'attachment', txt);
                }
              } else {
                const cached = getCachedText(db, f.id, 'attachment');
                if (cached) { parts.push(cached); stats.attachmentsIndexed += 1; stats.attachmentsFromCache += 1; }
              }
            }
            attachmentText = parts.join(' \n ');
          }
          return { id: r.id, data, body, attachmentText };
        });
        ins.run(buildThreadContent(t, messages));
        stats.rows += 1;
      }
    });

    rebuild();
    return stats;
  } finally {
    db.close();
  }
}

module.exports = { reindex, FTS_TOKENIZER };
