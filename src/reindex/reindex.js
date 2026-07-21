'use strict';
const Database = require('better-sqlite3');
const { buildThreadContent } = require('./build-content');

const FTS_TOKENIZER = 'porter unicode61 remove_diacritics 2';

function reindex(dbPath, options) {
  const tokenizer = (options && options.tokenizer) || FTS_TOKENIZER;
  const db = new Database(dbPath);
  try {
    db.pragma('busy_timeout = 5000');

    const threads = db.prepare('SELECT rowid, id, subject, data FROM Thread').all();
    const msgStmt = db.prepare('SELECT id, data FROM Message WHERE threadId = ? ORDER BY date ASC');
    const bodyStmt = db.prepare('SELECT value FROM MessageBody WHERE id = ?');

    const stats = { threads: threads.length, rows: 0, messagesSeen: 0, missingBodies: 0 };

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
          if (!bodyRow) stats.missingBodies += 1;
          return { id: r.id, data, body: bodyRow ? bodyRow.value : null };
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
