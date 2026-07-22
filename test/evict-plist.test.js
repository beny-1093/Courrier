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

test('enable --render produces a valid plist whose DECODED path is the real repo (handles & in the path)', () => {
  const outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-evict-plist-')), 'rendered.plist');
  execFileSync('bash', [enableScript, '--render', outFile], { encoding: 'utf8' });
  const rendered = fs.readFileSync(outFile, 'utf8');

  assert.doesNotMatch(rendered, /__REPO_DIR__/, 'no repo placeholder should remain');
  assert.doesNotMatch(rendered, /__NODE_BIN__/, 'no node-bin placeholder should remain');

  const json = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', outFile], { encoding: 'utf8' }));
  assert.deepEqual(json.ProgramArguments, ['/bin/bash', `${repo}/scripts/evict.sh`, '--apply']);
  assert.equal(json.RunAtLoad, false);
  assert.ok(json.EnvironmentVariables && typeof json.EnvironmentVariables.PATH === 'string');
  assert.match(json.EnvironmentVariables.PATH, /\/bin/);
  assert.equal(json.StandardOutPath, `${repo}/.backups/evict.log`);
});
