'use strict';
const { stripHtml } = require('./strip-html');
const { extractParticipants } = require('./participants');

// thread: { rowid, id, subject, data(raw JSON string) }
// messages: [{ id, data(parsed object), body(raw HTML string|null) }]
function buildThreadContent(thread, messages) {
  const fromSet = new Set();
  const toSet = new Set();
  const bodyParts = [];
  const fileParts = [];

  for (const m of messages) {
    const { from, to } = extractParticipants(m.data);
    from.forEach((x) => fromSet.add(x));
    to.forEach((x) => toSet.add(x));
    const text = stripHtml(m.body);
    if (text) bodyParts.push(text);
    if (m.attachmentText) bodyParts.push(m.attachmentText); // extracted document-attachment text
    for (const f of (m.data && m.data.files) || []) {
      if (f && f.filename) fileParts.push(f.filename);
      if (f && f.contentType) fileParts.push(f.contentType);
    }
  }

  let categories = '';
  try {
    const td = thread.data ? JSON.parse(thread.data) : {};
    const folders = (td.folders || []).map((f) => `${f.path || ''} ${f.role || ''}`.trim());
    const labels = (td.labels || []).map((l) => (l && l.name) || '');
    categories = folders.concat(labels).filter(Boolean).join(' ').trim();
  } catch (_) {
    categories = '';
  }

  return {
    rowid: thread.rowid,
    content_id: thread.id,
    subject: thread.subject || '',
    from_: Array.from(fromSet).join(' '),
    to_: Array.from(toSet).join(' '),
    categories,
    body: bodyParts.concat(fileParts).join(' \n '),
  };
}

module.exports = { buildThreadContent };
