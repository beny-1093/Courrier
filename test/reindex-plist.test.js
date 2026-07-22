'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const plist = path.join(repo, 'launchd', 'com.courrier.reindex.plist');
const enableScript = path.join(repo, 'scripts', 'enable-reindex.sh');

test('plist template exists, lints, and schedules safe-db.sh reindex nightly', () => {
  assert.ok(fs.existsSync(plist), 'plist missing');
  const out = execFileSync('plutil', ['-lint', plist], { encoding: 'utf8' });
  assert.match(out, /OK/);
  const body = fs.readFileSync(plist, 'utf8');
  assert.match(body, /com\.courrier\.reindex/);
  assert.match(body, /safe-db\.sh/);
  assert.match(body, /reindex/);
  assert.match(body, /StartCalendarInterval/);
});

test('plist does not run at load (enabling only schedules, never fires a live reindex)', () => {
  const body = fs.readFileSync(plist, 'utf8');
  // RunAtLoad must be false — otherwise bootstrapping would immediately reindex the live mailbox.
  assert.match(body, /<key>RunAtLoad<\/key>\s*<false\/>/);
});

test('plist sets a PATH so launchd can find node at 03:00', () => {
  const body = fs.readFileSync(plist, 'utf8');
  assert.match(body, /<key>EnvironmentVariables<\/key>/);
  assert.match(body, /<key>PATH<\/key>/);
});

test('enable --render produces a valid plist whose DECODED path is the real repo (handles & in the path)', () => {
  // The repo path contains '&' (my_apps&tools). Render is side-effect free — it does
  // NOT install or bootstrap anything. We verify the plist parses (valid XML — the &
  // must be XML-escaped) AND that the value launchd would see is the true repo path.
  const outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-plist-')), 'rendered.plist');
  execFileSync('bash', [enableScript, '--render', outFile], { encoding: 'utf8' });
  const rendered = fs.readFileSync(outFile, 'utf8');

  assert.doesNotMatch(rendered, /__REPO_DIR__/, 'no repo placeholder should remain');
  assert.doesNotMatch(rendered, /__NODE_BIN__/, 'no node-bin placeholder should remain');

  // Parse the plist the way launchd will (plutil → json) and check the resolved values.
  const json = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', outFile], { encoding: 'utf8' }));
  assert.deepEqual(json.ProgramArguments, ['/bin/bash', `${repo}/scripts/safe-db.sh`, 'reindex']);
  assert.equal(json.RunAtLoad, false);
  assert.ok(json.EnvironmentVariables && typeof json.EnvironmentVariables.PATH === 'string');
  assert.match(json.EnvironmentVariables.PATH, /\/bin/);
  assert.equal(json.StandardOutPath, `${repo}/.backups/reindex.log`);
});
