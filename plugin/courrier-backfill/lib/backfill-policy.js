'use strict';

// A message needs its body fetched iff it has no stored body. Unknown → assume missing.
function needsBackfill(d) {
  return !(d && d.hasBody === true);
}

function missingIds(descriptors) {
  return (descriptors || []).filter(needsBackfill).map((d) => d.id);
}

function selectBatch(descriptors, batchSize) {
  return missingIds(descriptors).slice(0, batchSize);
}

function batches(descriptors, batchSize) {
  const ids = missingIds(descriptors);
  const out = [];
  for (let i = 0; i < ids.length; i += batchSize) out.push(ids.slice(i, i + batchSize));
  return out;
}

function progress(descriptors) {
  const total = (descriptors || []).length;
  const missing = missingIds(descriptors).length;
  const done = total - missing;
  const pct = total === 0 ? 100 : Math.round((done / total) * 100);
  return { total, missing, done, pct };
}

module.exports = { needsBackfill, selectBatch, batches, progress };
