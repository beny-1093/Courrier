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

test('enable --render points the job at the TCC-safe runtime dir, NOT the repo in ~/Documents', () => {
  // launchd agents cannot read ~/Documents (TCC): running the repo copy fails
  // with "Operation not permitted". The job must run a synced runtime copy
  // under ~/Library instead. COURRIER_RUNTIME_DIR overrides for this test.
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-runtime-'));
  const outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-plist-')), 'rendered.plist');
  execFileSync('bash', [enableScript, '--render', outFile], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { COURRIER_RUNTIME_DIR: runtimeDir }),
  });
  const rendered = fs.readFileSync(outFile, 'utf8');

  assert.doesNotMatch(rendered, /__RUNTIME_DIR__/, 'no runtime placeholder should remain');
  assert.doesNotMatch(rendered, /__NODE_BIN__/, 'no node-bin placeholder should remain');

  // Parse the plist the way launchd will (plutil → json) and check the resolved values.
  const json = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', outFile], { encoding: 'utf8' }));
  assert.deepEqual(json.ProgramArguments, ['/bin/bash', `${runtimeDir}/scripts/safe-db.sh`, 'reindex']);
  assert.ok(!json.ProgramArguments[1].includes('Documents'), 'must not execute from TCC-protected ~/Documents');
  assert.equal(json.RunAtLoad, false);
  assert.ok(json.EnvironmentVariables && typeof json.EnvironmentVariables.PATH === 'string');
  assert.match(json.EnvironmentVariables.PATH, /\/bin/);
  assert.equal(json.StandardOutPath, `${runtimeDir}/.backups/reindex.log`);
});
