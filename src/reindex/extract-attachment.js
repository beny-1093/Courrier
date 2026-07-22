'use strict';
const fs = require('node:fs');
const cp = require('node:child_process');

// Extension → extraction strategy. Everything else (images, archives, …) is skipped.
const EXT = {
  pdf: 'pdf',
  docx: 'office', doc: 'office', rtf: 'office', html: 'office', htm: 'office', odt: 'office',
  xlsx: 'office-xml', pptx: 'office-xml',
  txt: 'text', csv: 'text', md: 'text', log: 'text', json: 'text',
};

function extForName(filename) {
  const m = String(filename || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

function extractorFor(filename) {
  return EXT[extForName(filename)] || null;
}

function clean(s, maxBytes) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > maxBytes ? s.slice(0, maxBytes) : s;
}

// Run a command, returning stdout as text; '' on any failure (never throws).
function run(cmd, args) {
  try {
    return cp.execFileSync(cmd, args, {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 20000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (_) { return ''; }
}

// Extract searchable plain text from a document attachment. Best-effort: '' on any failure.
function extractText(filePath, filename, opts = {}) {
  const maxBytes = opts.maxBytes != null ? opts.maxBytes : 32768;
  const kind = extractorFor(filename);
  if (!kind || !filePath) return '';
  try {
    if (kind === 'pdf') {
      return clean(run('pdftotext', ['-q', '-enc', 'UTF-8', filePath, '-']), maxBytes);
    }
    if (kind === 'office') {
      return clean(run('textutil', ['-convert', 'txt', '-stdout', filePath]), maxBytes);
    }
    if (kind === 'office-xml') {
      const member = extForName(filename) === 'xlsx' ? 'xl/sharedStrings.xml' : 'ppt/slides/slide*.xml';
      const raw = run('unzip', ['-p', filePath, member]) || run('unzip', ['-p', filePath, '*.xml']);
      return clean(String(raw).replace(/<[^>]*>/g, ' '), maxBytes);
    }
    if (kind === 'text') {
      return clean(fs.readFileSync(filePath, { encoding: 'utf8' }), maxBytes);
    }
  } catch (_) { return ''; }
  return '';
}

module.exports = { extForName, extractorFor, extractText };
