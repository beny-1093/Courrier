'use strict';

// Pure aggregation — runs both inside Mailspring (fed by DatabaseStore rows +
// fs.stat) and in plain node tests.

function formatBytes(n) {
  if (n < 1000) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n;
  for (const u of units) {
    v /= 1024;
    if (v < 1000 || u === 'TB') return `${v.toFixed(1)} ${u}`;
  }
}

// bodyRows: [{accountId, bytes}] (one row per account, from SQL GROUP BY)
// fileRows: [{id, accountId}]; sizeOf(fileId) -> on-disk bytes (0 if absent)
function aggregateUsage(bodyRows, fileRows, sizeOf) {
  const byAccount = {};
  const bucket = (accountId) => {
    if (!accountId) return null;
    if (!byAccount[accountId]) byAccount[accountId] = { bodyBytes: 0, attachmentBytes: 0, totalBytes: 0 };
    return byAccount[accountId];
  };

  let bodyBytes = 0;
  for (const r of bodyRows || []) {
    const bytes = r.bytes || 0;
    bodyBytes += bytes;
    const b = bucket(r.accountId);
    if (b) { b.bodyBytes += bytes; b.totalBytes += bytes; }
  }

  let attachmentBytes = 0;
  for (const r of fileRows || []) {
    const bytes = sizeOf(r.id) || 0;
    attachmentBytes += bytes;
    const b = bucket(r.accountId);
    if (b) { b.attachmentBytes += bytes; b.totalBytes += bytes; }
  }

  return { byAccount, bodyBytes, attachmentBytes, totalBytes: bodyBytes + attachmentBytes };
}

module.exports = { aggregateUsage, formatBytes };
