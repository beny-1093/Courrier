'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const install = path.join(repo, 'scripts', 'install-backfill-plugin.sh');

test('install --dry-run plans a copy into the Mailspring packages dir', () => {
  const env = Object.assign({}, process.env, {
    COURRIER_DRY_RUN: '1', MAILSPRING_DATA: '/tmp/ms-fixture',
  });
  const out = execFileSync('bash', [install], { encoding: 'utf8', env });
  assert.match(out, /PLAN copy .*plugin\/courrier-backfill/);
  assert.match(out, /PLAN dest .*\/tmp\/ms-fixture\/packages\/courrier-backfill/);
});
