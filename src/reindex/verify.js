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
      let hits = [];
      let error = null;
      try {
        // A malformed FTS5 MATCH (e.g. an unquoted term with '.') must fail the
        // golden closed, not throw and crash the whole verification.
        hits = db.prepare('SELECT content_id FROM ThreadSearch WHERE ThreadSearch MATCH ?')
          .all(g.match).map((r) => r.content_id);
      } catch (e) {
        error = e.message;
      }
      return { match: g.match, expect: g.expect, ok: error === null && hits.includes(g.expect), hits, error };
    });

    const ok =
      integrity === 'ok' &&
      thCount > 0 &&            // never certify an empty index (wiped/wrong DB)
      tsCount === thCount &&
      tsCount === linked &&
      goldenResults.every((g) => g.ok);

    return { ok, integrity, tsCount, thCount, linked, goldenResults };
  } finally {
    db.close();
  }
}

module.exports = { verify };
