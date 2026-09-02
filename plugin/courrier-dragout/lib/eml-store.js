'use strict';
const fs = require('fs');
const path = require('path');
const { uniqueName } = require('./eml-name');

// On-disk lifecycle for dragged-out .eml files.
//
// Two properties matter and are both enforced here:
//
// 1. NEVER PUBLISH AN INCOMPLETE FILE. mailsync writes the RFC822 bytes itself,
//    to a path we hand it, and it can fail (offline, message gone from the
//    server, evicted account) leaving the file missing or 0 bytes. So the task
//    always writes to a STAGING path, and only a non-empty result is renamed
//    into place. Finder must never receive an empty .eml.
//
// 2. STAY INSIDE THE ROOT. Ids and subjects originate in message data; they are
//    basenamed before being joined so a crafted value cannot make mailsync write
//    outside our temp directory.

function safeSegment(s) {
  // basename() strips any directory part; the replace also kills '..' itself.
  const base = path.basename(String(s == null ? '' : s));
  const cleaned = base.replace(/[/\\]/g, '_').replace(/^\.+$/, '_');
  return cleaned.length > 0 ? cleaned : '_';
}

function createStore(opts) {
  const root = opts.root;
  // 0700: these files hold complete email bodies and attachments.
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(root, 0o700); } catch (_) { /* best effort */ }

  const staging = path.join(root, '.staging');
  fs.mkdirSync(staging, { recursive: true, mode: 0o700 });

  function stagePath(id) {
    return path.join(staging, `${safeSegment(id)}.part`);
  }

  function finalPath(name) {
    return path.join(root, safeSegment(name));
  }

  function promote(stage, desiredName) {
    let size = -1;
    try { size = fs.statSync(stage).size; } catch (_) { size = -1; }
    if (size <= 0) {
      try { fs.unlinkSync(stage); } catch (_) { /* nothing to clean */ }
      throw new Error(`refusing to publish an empty or missing .eml (${stage})`);
    }
    const name = uniqueName(safeSegment(desiredName), (n) => fs.existsSync(path.join(root, n)));
    const dest = path.join(root, name);
    fs.renameSync(stage, dest);
    return dest;
  }

  // Dragged files must outlive the drag itself: Finder copies on DROP, which can
  // be seconds later, and the user may drop into a slow destination. So sweep on
  // age, generously, rather than deleting after the drag ends.
  function sweep(maxAgeMs) {
    const cutoff = Date.now() - maxAgeMs;
    for (const dir of [root, staging]) {
      let entries = [];
      try { entries = fs.readdirSync(dir); } catch (_) { continue; }
      for (const entry of entries) {
        const p = path.join(dir, entry);
        try {
          const st = fs.statSync(p);
          if (st.isFile() && st.mtimeMs < cutoff) fs.unlinkSync(p);
        } catch (_) { /* raced or locked — leave it for the next sweep */ }
      }
    }
  }

  return { root, staging, stagePath, finalPath, promote, sweep };
}

module.exports = { createStore };
