'use strict';

// Filename derivation for dragged-out messages.
//
// Mirrors upstream Mailspring 1.21's services/eml-utils.js defaultEmlFilename()
// so a dragged file is named the same way "Download as .eml" names it — 1.19.1
// (our target) does not ship that module, so we reimplement its behaviour, plus
// several hardenings upstream lacks.

const MAX_STEM_CHARS = 80;
const MAX_NAME_BYTES = 255; // ext4/APFS per-component limit

// '/' and ':' break paths on HFS/APFS; <>\|*?" break Windows and SMB shares.
// '#' and '%' matter for a different reason: the drag promise passes the file as
// a file:// URL, where '#' starts a fragment (truncating the path) and '%' begins
// a percent-escape (double-encoding). Mailspring's own illegalPathCharactersRegexp
// (src/regexp-utils.js) also includes '#'.
const ILLEGAL = /[/?<>\\:*|"#%]/g;
const CONTROL = /[\u0000-\u001f\u007f]/g;

function trimTail(s) {
  // Trailing dots and spaces are silently dropped or rejected by several
  // filesystems (and hide the real extension on Windows).
  return s.replace(/[.\s]+$/, '');
}

// substring() splits surrogate pairs, leaving a lone half that renders as a
// replacement char; iterate code points instead.
function truncateCodePoints(s, max) {
  const cps = Array.from(s);
  return cps.length <= max ? s : cps.slice(0, max).join('');
}

function truncateBytes(s, maxBytes) {
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
  const cps = Array.from(s);
  let out = '';
  for (const cp of cps) {
    if (Buffer.byteLength(out + cp, 'utf8') > maxBytes) break;
    out += cp;
  }
  return out;
}

function emlFilename(subject) {
  let name = String(subject == null ? '' : subject);
  // Compose accents so 'é' is one code point, keeping byte counting predictable
  // and matching what Finder displays.
  try { name = name.normalize('NFC'); } catch (_) { /* older ICU */ }
  name = name.trim();
  name = name.replace(ILLEGAL, '_');
  name = name.replace(CONTROL, '');
  name = truncateCodePoints(name, MAX_STEM_CHARS);
  // Re-trim AFTER truncating: the cut can expose new trailing dots/spaces.
  name = trimTail(name);
  // A leading dot would make the file invisible in Finder.
  name = name.replace(/^\.+/, '_');
  name = truncateBytes(name, MAX_NAME_BYTES - '.eml'.length);
  name = trimTail(name);
  if (name.length === 0) name = 'untitled';
  return `${name}.eml`;
}

// Finder will happily overwrite a same-named file, and dragging two messages
// that share a subject is common (threads!), so number duplicates instead.
function uniqueName(filename, exists) {
  if (!exists(filename)) return filename;
  const ext = '.eml';
  const stem = filename.endsWith(ext) ? filename.slice(0, -ext.length) : filename;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!exists(candidate)) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

module.exports = { emlFilename, uniqueName };
