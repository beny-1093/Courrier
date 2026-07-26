'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const ASAR = '/Applications/Mailspring.app/Contents/Resources/app.asar';
const haveApp = fs.existsSync(ASAR);

// Applies a patch file to a tree extracted from the LIVE app's asar — proves
// the branding patches still apply to what is actually installed.
// Un-brand extracted source so the patch applies cleanly even when the live app
// is already branded (apply-branding rewrites these files in place).
function unbrand(f, text) {
  if (f === 'src/intl.js') {
    return text.replace(/\(localizations\[en\] \|\| en\)\.replace\(\/Mailspring\/g, 'Courrier'\)/g, 'localizations[en] || en');
  }
  if (f === 'static/index.html') {
    return text.replace('<title>Courrier</title>', '<title>Mailspring</title>');
  }
  return text;
}

function applyToLiveTree(files, patchFile) {
  const asar = require('@electron/asar');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-brand-'));
  for (const f of files) {
    const dest = path.join(dir, f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, unbrand(f, asar.extractFile(ASAR, f).toString()));
  }
  execFileSync('patch', ['-p1', '-i', patchFile], { cwd: dir, encoding: 'utf8' });
  return dir;
}

test('intl patch makes localized() rebrand Mailspring -> Courrier', { skip: !haveApp }, () => {
  const dir = applyToLiveTree(['src/intl.js'], path.join(repo, 'patches', 'src_intl.js.patch'));
  const out = fs.readFileSync(path.join(dir, 'src/intl.js'), 'utf8');
  assert.match(out, /replace\(\/Mailspring\/g, 'Courrier'\)/);

  // The patched module must actually WORK: localized('...') rebrands.
  // intl.js requires electron at module top (main-process locale lookup) — stub it.
  const fakeRequire = (name) => (name === 'electron' ? { app: { getLocale: () => 'en' } } : require(name));
  fs.mkdirSync(path.join(dir, 'lang'), { recursive: true }); // module scans ../lang at load
  const mod = { exports: {} };
  new Function('exports', 'require', 'module', '__dirname', out)(mod.exports, fakeRequire, mod, path.join(dir, 'src'));
  assert.equal(mod.exports.localized('Update Mailspring'), 'Update Courrier');
  assert.equal(mod.exports.localized('Sent from Mailspring, %@', 'x'), 'Sent from Courrier, x');
  assert.equal(mod.exports.localizedReactFragment('Mailspring Pro'), 'Courrier Pro');
});

test('index.html patch renames the window title', { skip: !haveApp }, () => {
  const dir = applyToLiveTree(['static/index.html'], path.join(repo, 'patches', 'static_index.html.patch'));
  const out = fs.readFileSync(path.join(dir, 'static/index.html'), 'utf8');
  assert.match(out, /<title>Courrier<\/title>/);
  assert.doesNotMatch(out, /<title>Mailspring<\/title>/);
});
