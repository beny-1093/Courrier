'use strict';

// Persists stripped body text (kind='body', id=Message.id) and extracted
// attachment text (kind='attachment', id=File.id) so the reindexer can still
// find them after eviction deletes the live MessageBody row / attachment file.
function ensureCacheSchema(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS CourrierTextCache (' +
    'id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(id, kind))'
  );
}

function getCachedText(db, id, kind) {
  const row = db.prepare('SELECT text FROM CourrierTextCache WHERE id = ? AND kind = ?').get(id, kind);
  return row ? row.text : null;
}

function setCachedText(db, id, kind, text) {
  if (!text) return; // never overwrite a real cached value with nothing
  db.prepare(
    'INSERT INTO CourrierTextCache(id, kind, text) VALUES (?,?,?) ' +
    'ON CONFLICT(id, kind) DO UPDATE SET text = excluded.text'
  ).run(id, kind, text);
}

module.exports = { ensureCacheSchema, getCachedText, setCachedText };
