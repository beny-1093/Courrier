'use strict';
const Database = require('better-sqlite3');

function verify(dbPath, goldens) {
  const checks = goldens || [];
  const db = new Database(dbPath, { readonly: true });
  try {
    const integrity = db.pragma('integrity_check', { simple: true });
    const tsCount = db.prepare('SELECT COUNT(*) c FROM ThreadSearch').get().c;
    const thCount = db.prepare('SELECT COUNT(*) c FROM Thread').get().c;
    const linked = db.prepare(
      'SELECT COUNT(*) c FROM ThreadSearch ts JOIN Thread t ON t.rowid = ts.rowid AND t.id = ts.content_id'
    ).get().c;

    const goldenResults = checks.map((g) => {
      const hits = db.prepare('SELECT content_id FROM ThreadSearch WHERE ThreadSearch MATCH ?')
        .all(g.match).map((r) => r.content_id);
      return { match: g.match, expect: g.expect, ok: hits.includes(g.expect), hits };
    });

    const ok =
      integrity === 'ok' &&
      tsCount === thCount &&
      tsCount === linked &&
      goldenResults.every((g) => g.ok);

    return { ok, integrity, tsCount, thCount, linked, goldenResults };
  } finally {
    db.close();
  }
}

module.exports = { verify };
