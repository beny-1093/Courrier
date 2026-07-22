'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Mirrors Mailspring AttachmentStore.pathForFile:
//   const id = file.id.toLowerCase(); files/<id[0:2]>/<id[2:4]>/<id>/<name>
function attachmentDir(fileId) {
  const id = String(fileId || '').toLowerCase();
  if (id.length < 4) return null;
  return path.join(id.slice(0, 2), id.slice(2, 4), id);
}

// Absolute path of the single (non-dot) file in the attachment dir, or null.
function resolveFilePath(fileId, filesDir) {
  const rel = attachmentDir(fileId);
  if (!rel || !filesDir) return null;
  const dir = path.join(filesDir, rel);
  let entries;
  try { entries = fs.readdirSync(dir); } catch (_) { return null; }
  const files = entries.filter((e) => !e.startsWith('.'));
  if (files.length === 0) return null;
  return path.join(dir, files[0]);
}

module.exports = { attachmentDir, resolveFilePath };
