'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const script = path.join(repo, 'scripts', 'install-storage-plugin.sh');

test('dry run prints the plan without copying', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-msdata-'));
  const out = execFileSync('bash', [script], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { MAILSPRING_DATA: data, COURRIER_DRY_RUN: '1' }),
  });
  assert.match(out, /PLAN/);
  assert.ok(!fs.existsSync(path.join(data, 'packages', 'courrier-storage')));
});

test('install copies the plugin and points at the launchd job for Evict-now', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-msdata-'));
  const out = execFileSync('bash', [script], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { MAILSPRING_DATA: data }),
  });
  assert.match(out, /Installed courrier-storage/);
  assert.match(out, /enable-evict\.sh/); // reminds that the button needs the launchd job
  const dest = path.join(data, 'packages', 'courrier-storage');
  assert.ok(fs.existsSync(path.join(dest, 'package.json')));
  assert.ok(fs.existsSync(path.join(dest, 'lib', 'main.js')));
});

test('reinstall replaces a previous copy cleanly', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-msdata-'));
  const env = Object.assign({}, process.env, { MAILSPRING_DATA: data });
  execFileSync('bash', [script], { encoding: 'utf8', env });
  const marker = path.join(data, 'packages', 'courrier-storage', 'STALE');
  fs.writeFileSync(marker, 'old');
  execFileSync('bash', [script], { encoding: 'utf8', env });
  assert.ok(!fs.existsSync(marker), 'stale files from a previous install must be gone');
});
