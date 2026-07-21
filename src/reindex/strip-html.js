'use strict';

const NAMED = {
  '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>',
  '&quot;': '"', '&#39;': "'", '&apos;': "'", '&eacute;': 'é',
};

function stripHtml(input) {
  if (!input) return '';
  let s = String(input);
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<\/?(br|p|div|li|tr|td|th|h[1-6]|table|ul|ol|blockquote|section|article)\b[^>]*>/gi, ' ');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/&nbsp;|&amp;|&lt;|&gt;|&quot;|&#39;|&apos;|&eacute;/g, (m) => NAMED[m]);
  s = s.replace(/&#(\d+);/g, (_, n) => safeCodePoint(parseInt(n, 10)));
  s = s.replace(/&#x([0-9a-fA-F]+);/g, (_, n) => safeCodePoint(parseInt(n, 16)));
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function safeCodePoint(n) {
  try { return String.fromCodePoint(n); } catch (_) { return ' '; }
}

module.exports = { stripHtml };
