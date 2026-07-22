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

// Absolute paths of every (non-dot) file in the attachment dir; [] if none.
function listFilePaths(fileId, filesDir) {
  const rel = attachmentDir(fileId);
  if (!rel || !filesDir) return [];
  const dir = path.join(filesDir, rel);
  let entries;
  try { entries = fs.readdirSync(dir); } catch (_) { return []; }
  return entries.filter((e) => !e.startsWith('.')).map((e) => path.join(dir, e));
}

// Absolute path of the first (non-dot) file in the attachment dir, or null.
function resolveFilePath(fileId, filesDir) {
  const files = listFilePaths(fileId, filesDir);
  return files.length > 0 ? files[0] : null;
}

module.exports = { attachmentDir, resolveFilePath, listFilePaths };
