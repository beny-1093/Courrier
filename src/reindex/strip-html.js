'use strict';

const NAMED = {
  '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>',
  '&quot;': '"', '&#39;': "'", '&apos;': "'", '&eacute;': 'é',
};

// Block-level tags become a space (word boundary); inline tags are removed
// with no space so runs split across inline markup (e.g. Outlook <span>s) rejoin.
const BLOCK_TAGS = /<\/?(br|hr|p|div|li|tr|td|th|thead|tbody|caption|h[1-6]|table|ul|ol|dl|dt|dd|blockquote|pre|section|article|header|footer|nav|aside|main|address|figure)\b[^>]*>/gi;

function stripHtml(input) {
  if (!input) return '';
  let s = String(input);
  // Remove comments first (incl. Outlook/MSO conditionals and any '>' inside the
  // comment body) so their contents don't leak into the indexed text.
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(BLOCK_TAGS, ' ');
  s = s.replace(/<[^>]+>/g, '');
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
