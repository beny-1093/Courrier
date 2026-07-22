'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const plist = path.join(repo, 'launchd', 'com.courrier.evict.plist');
const enableScript = path.join(repo, 'scripts', 'enable-evict.sh');

test('plist template exists, lints, and schedules evict.sh --apply nightly', () => {
  assert.ok(fs.existsSync(plist), 'plist missing');
  const out = execFileSync('plutil', ['-lint', plist], { encoding: 'utf8' });
  assert.match(out, /OK/);
  const body = fs.readFileSync(plist, 'utf8');
  assert.match(body, /com\.courrier\.evict/);
  assert.match(body, /evict\.sh/);
  assert.match(body, /--apply/);
  assert.match(body, /StartCalendarInterval/);
});

test('plist runs after the nightly reindex (03:15, not 03:00)', () => {
  const body = fs.readFileSync(plist, 'utf8');
  const hourMatch = body.match(/<key>Hour<\/key>\s*<integer>(\d+)<\/integer>/);
  const minuteMatch = body.match(/<key>Minute<\/key>\s*<integer>(\d+)<\/integer>/);
  assert.ok(hourMatch && minuteMatch, 'Hour/Minute not found');
  assert.equal(Number(hourMatch[1]), 3);
  assert.ok(Number(minuteMatch[1]) > 0, 'must run after :00 reindex, not at the same instant');
});

test('plist does not run at load (enabling only schedules, never fires a live eviction)', () => {
  const body = fs.readFileSync(plist, 'utf8');
  assert.match(body, /<key>RunAtLoad<\/key>\s*<false\/>/);
});

test('plist sets a PATH so launchd can find node at night', () => {
  const body = fs.readFileSync(plist, 'utf8');
  assert.match(body, /<key>EnvironmentVariables<\/key>/);
  assert.match(body, /<key>PATH<\/key>/);
});

test('enable --render points the job at the TCC-safe runtime dir, NOT the repo in ~/Documents', () => {
  // launchd agents cannot read ~/Documents (TCC): running the repo copy fails
  // with "Operation not permitted". The job must run a synced runtime copy
  // under ~/Library instead. COURRIER_RUNTIME_DIR overrides for this test.
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-runtime-'));
  const outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-evict-plist-')), 'rendered.plist');
  execFileSync('bash', [enableScript, '--render', outFile], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { COURRIER_RUNTIME_DIR: runtimeDir }),
  });
  const rendered = fs.readFileSync(outFile, 'utf8');

  assert.doesNotMatch(rendered, /__RUNTIME_DIR__/, 'no runtime placeholder should remain');
  assert.doesNotMatch(rendered, /__NODE_BIN__/, 'no node-bin placeholder should remain');

  const json = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', outFile], { encoding: 'utf8' }));
  assert.deepEqual(json.ProgramArguments, ['/bin/bash', `${runtimeDir}/scripts/evict.sh`, '--apply']);
  assert.ok(!json.ProgramArguments[1].includes('Documents'), 'must not execute from TCC-protected ~/Documents');
  assert.equal(json.RunAtLoad, false);
  assert.ok(json.EnvironmentVariables && typeof json.EnvironmentVariables.PATH === 'string');
  assert.match(json.EnvironmentVariables.PATH, /\/bin/);
  assert.equal(json.StandardOutPath, `${runtimeDir}/.backups/evict.log`);
});

test('enable --sync-only copies a runnable runtime (scripts, src, node_modules) outside ~/Documents', () => {
  const runtimeDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-runtime-')), 'rt');
  execFileSync('bash', [enableScript, '--sync-only'], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { COURRIER_RUNTIME_DIR: runtimeDir }),
  });
  for (const f of ['scripts/evict.sh', 'scripts/evict.js', 'scripts/safe-db.sh', 'scripts/reindex.js',
                   'scripts/lib/mailspring-safety.sh', 'src/reindex/evict.js', 'src/reindex/reindex.js',
                   'node_modules/better-sqlite3/package.json']) {
    assert.ok(fs.existsSync(path.join(runtimeDir, f)), `${f} missing from synced runtime`);
  }
  // The synced eviction engine must actually RUN from there (node resolves its deps).
  const out = execFileSync('node', ['-e', 'const {evict}=require(process.argv[1]+"/src/reindex/evict"); console.log(typeof evict)', runtimeDir], { encoding: 'utf8' });
  assert.match(out, /function/);
});
