'use strict';

// Mailspring's thread list already publishes what it is dragging, for its own
// internal drag-to-folder feature:
//
//   internal_packages/thread-list/lib/thread-list.js  _onDragItems(event, items)
//     event.dataTransfer.setData('mailspring-threads-data',
//                                JSON.stringify({ threadIds, accountIds }))
//
// Reading that payload is strictly better than re-deriving the selection from a
// store: it is by definition what the app itself considers dragged, so a drag of
// an unselected row (which does NOT change the selection) still resolves correctly.
const MAILSPRING_THREADS_KEY = 'mailspring-threads-data';

// Never throws: this runs inside dragstart, and an exception there would break
// Mailspring's own drag-to-folder behaviour.
function parseThreadsPayload(dataTransfer) {
  if (!dataTransfer || typeof dataTransfer.getData !== 'function') return null;

  let raw;
  try {
    raw = dataTransfer.getData(MAILSPRING_THREADS_KEY);
  } catch (_) {
    return null; // some drag sources deny reads
  }
  if (!raw) return null;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    return null;
  }
  if (!parsed || !Array.isArray(parsed.threadIds)) return null;

  // Ids reach a filesystem path later; keep only strings so a non-string can
  // never reach path.join(). (Traversal is handled at path-construction time,
  // not here — this layer only reports what was dragged.)
  const threadIds = parsed.threadIds.filter((t) => typeof t === 'string' && t.length > 0);
  if (threadIds.length === 0) return null;

  const accountIds = Array.isArray(parsed.accountIds)
    ? parsed.accountIds.filter((a) => typeof a === 'string' && a.length > 0)
    : [];

  return { threadIds, accountIds };
}

module.exports = { parseThreadsPayload, MAILSPRING_THREADS_KEY };
