'use strict';

function contactToTokens(p) {
  if (!p || !p.email) return '';
  const name = p.name && p.name !== p.email ? String(p.name).trim() : '';
  return `${name} ${p.email}`.trim();
}

function extractParticipants(messageData) {
  const d = messageData || {};
  const from = (d.from || []).map(contactToTokens).filter(Boolean);
  const to = [].concat(d.to || [], d.cc || [], d.bcc || [])
    .map(contactToTokens).filter(Boolean);
  return { from, to };
}

module.exports = { extractParticipants, contactToTokens };
