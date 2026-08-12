'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const script = path.join(repo, 'scripts', 'apply-branding.sh');
const LIVE_ASAR = '/Applications/Mailspring.app/Contents/Resources/app.asar';
const haveApp = fs.existsSync(LIVE_ASAR);

// Build a throwaway .app bundle whose asar contains the REAL vanilla intl.js +
// index.html (pulled from the installed app) so the real branding patches apply
// with correct line context, plus the icon/plist scaffolding.
function fakeApp() {
  const asar = require('@electron/asar');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-fakeapp-'));
  const app = path.join(dir, 'Mailspring.app');
  const res = path.join(app, 'Contents', 'Resources');
  fs.mkdirSync(res, { recursive: true });

  const asrc = path.join(dir, 'asrc');
  fs.mkdirSync(path.join(asrc, 'src'), { recursive: true });
  fs.mkdirSync(path.join(asrc, 'static', 'images', 'preferences', 'tabs'), { recursive: true });
  fs.writeFileSync(path.join(asrc, 'package.json'), JSON.stringify({ name: 'mailspring', version: '9.9.9' }));
  // Normalize sources back to VANILLA so the fixture is deterministic even when
  // the installed app is already branded (which it is after apply-branding runs
  // for real). This un-does exactly what the two branding patches do.
  const vanillaIntl = asar.extractFile(LIVE_ASAR, 'src/intl.js').toString()
    .replace(/\(localizations\[en\] \|\| en\)\.replace\(\/Mailspring\/g, 'Courrier'\)/g, 'localizations[en] || en');
  const vanillaHtml = asar.extractFile(LIVE_ASAR, 'static/index.html').toString()
    .replace('<title>Courrier</title>', '<title>Mailspring</title>');
  fs.writeFileSync(path.join(asrc, 'src', 'intl.js'), vanillaIntl);
  fs.writeFileSync(path.join(asrc, 'static', 'index.html'), vanillaHtml);

  const build = path.join(dir, 'build');
  execFileSync('node', [path.join(repo, 'scripts', 'pack-asar.js'), asrc, build]);
  fs.copyFileSync(path.join(build, 'app.asar'), path.join(res, 'app.asar'));
  fs.writeFileSync(path.join(res, 'electron.icns'), 'OLDICNS');

  // Info.plist with CFBundleName Mailspring
  const contents = path.join(app, 'Contents');
  fs.writeFileSync(path.join(contents, 'Info.plist'),
    '<?xml version="1.0"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0"><dict>\n<key>CFBundleName</key><string>Mailspring</string>\n' +
    '<key>CFBundleIconFile</key><string>electron.icns</string>\n</dict></plist>\n');
  return app;
}

// @electron/asar memoises archive headers in a module-level filesystemCache keyed
// by archive path (lib/disk.js). apply-branding.sh REPLACES app.asar at the same
// path, so an in-process second read returns the STALE archive. Every read here
// therefore runs in a fresh node process.
function readAsarFileRaw(app, f) {
  return execFileSync('node', [
    '-e',
    'process.stdout.write(require("@electron/asar").extractFile(process.argv[1], process.argv[2]))',
    path.join(app, 'Contents', 'Resources', 'app.asar'),
    f,
  ], { cwd: repo, maxBuffer: 64 * 1024 * 1024 });
}
function readAsarFile(app, f) {
  return readAsarFileRaw(app, f).toString();
}
function listAsar(app) {
  return JSON.parse(execFileSync('node', [
    '-e',
    'process.stdout.write(JSON.stringify(require("@electron/asar").listPackage(process.argv[1])))',
    path.join(app, 'Contents', 'Resources', 'app.asar'),
  ], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
}

const env = { COURRIER_SKIP_QUIT: '1', COURRIER_NO_RELAUNCH: '1', COURRIER_SKIP_ICON_CACHE: '1' };

test('apply-branding rebrands text, swaps the icns, injects the storage tab icon, sets bundle name', { skip: !haveApp }, () => {
  // Icons must be built first (assets/build/courrier.icns etc.)
  if (!fs.existsSync(path.join(repo, 'assets', 'build', 'courrier.icns'))) execFileSync('bash', [path.join(repo, 'scripts', 'build-icons.sh')]);
  const app = fakeApp();
  execFileSync('bash', [script, app], { encoding: 'utf8', env: Object.assign({}, process.env, env) });

  assert.match(readAsarFile(app, 'static/index.html'), /<title>Courrier<\/title>/);
  assert.match(readAsarFile(app, 'src/intl.js'), /replace\(\/Mailspring\/g, 'Courrier'\)/);

  // Storage tab icons injected into the asar where RetinaImg resolves them.
  const list = listAsar(app);
  assert.ok(list.includes(path.join('/static/images/preferences/tabs/icon-preferences-storage@1x.png')));
  assert.ok(list.includes(path.join('/static/images/preferences/tabs/icon-preferences-storage@2x.png')));

  // App icon replaced.
  const icns = fs.readFileSync(path.join(app, 'Contents', 'Resources', 'electron.icns'));
  assert.notEqual(icns.toString(), 'OLDICNS');
  assert.ok(icns.length > 1000, 'real icns should be substantial');

  // Info.plist must be left BYTE-UNCHANGED: it is sealed by the bundle's ad-hoc
  // signature, and any edit makes macOS refuse to launch the app ("invalid
  // Info.plist"). The app name stays Mailspring; branding lives in the asar+icns.
  const plist = fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8');
  assert.match(plist, /<key>CFBundleName<\/key><string>Mailspring<\/string>/);
});

// Regression: the idempotency guard used to test only "is the window title
// Courrier?". That made a rerun after the ARTWORK changed a no-op, silently
// leaving the old icon installed — which is exactly how a stale icon ships.
// The guard must key on a fingerprint of the patches AND the built icons.
test('a rerun after the icons change actually reinstalls the new icons', { skip: !haveApp }, () => {
  const build = path.join(repo, 'assets', 'build');
  if (!fs.existsSync(path.join(build, 'courrier.icns'))) {
    execFileSync('bash', [path.join(repo, 'scripts', 'build-icons.sh')]);
  }
  const app = fakeApp();
  execFileSync('bash', [script, app], { encoding: 'utf8', env: Object.assign({}, process.env, env) });

  const icnsPath = path.join(app, 'Contents', 'Resources', 'electron.icns');
  const tabPath = '/static/images/preferences/tabs/icon-preferences-storage@2x.png';
  const firstIcns = fs.readFileSync(icnsPath);
  const firstTab = readAsarFileRaw(app, tabPath.slice(1));

  // Simulate the author re-exporting artwork. Do it in a PRIVATE copy of the build
  // dir via COURRIER_BUILD_DIR — mutating the repo's shared assets/build would race
  // build-icons.test.js running in parallel (observed as a one-in-N suite failure).
  const altBuild = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-altbuild-'));
  for (const f of fs.readdirSync(build)) fs.copyFileSync(path.join(build, f), path.join(altBuild, f));
  for (const f of ['courrier.icns', 'icon-preferences-storage@2x.png']) {
    fs.appendFileSync(path.join(altBuild, f), 'NEWART');
  }

  const out = execFileSync('bash', [script, app], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, env, { COURRIER_BUILD_DIR: altBuild }),
  });
  assert.doesNotMatch(out, /already branded/, 'must NOT short-circuit when the artwork changed');

  const secondIcns = fs.readFileSync(icnsPath);
  const secondTab = readAsarFileRaw(app, tabPath.slice(1));
  assert.ok(!firstIcns.equals(secondIcns), 'the new .icns must be installed on rerun');
  assert.ok(!firstTab.equals(secondTab), 'the new tab icon must be installed on rerun');
  // and the text branding must still be intact, applied exactly once
  const intl = readAsarFile(app, 'src/intl.js');
  assert.equal((intl.match(/replace\(\/Mailspring\/g/g) || []).length, 2);
  assert.match(readAsarFile(app, 'static/index.html'), /<title>Courrier<\/title>/);
});

test('apply-branding is idempotent (rerun does not double-patch or corrupt)', { skip: !haveApp }, () => {
  if (!fs.existsSync(path.join(repo, 'assets', 'build', 'courrier.icns'))) execFileSync('bash', [path.join(repo, 'scripts', 'build-icons.sh')]);
  const app = fakeApp();
  execFileSync('bash', [script, app], { encoding: 'utf8', env: Object.assign({}, process.env, env) });
  const countAfterFirst = (readAsarFile(app, 'src/intl.js').match(/replace\(\/Mailspring\/g/g) || []).length;
  assert.ok(countAfterFirst >= 1);

  const out = execFileSync('bash', [script, app], { encoding: 'utf8', env: Object.assign({}, process.env, env) });
  assert.match(out, /already branded/);
  // Rerun must not add more rebrand replaces (no double-patch).
  const countAfterSecond = (readAsarFile(app, 'src/intl.js').match(/replace\(\/Mailspring\/g/g) || []).length;
  assert.equal(countAfterSecond, countAfterFirst);
  assert.match(readAsarFile(app, 'static/index.html'), /<title>Courrier<\/title>/);
});
