'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const plist = path.join(__dirname, '..', 'launchd', 'com.courrier.reindex.plist');

test('plist exists and is valid, runs safe-db.sh reindex nightly', () => {
  assert.ok(fs.existsSync(plist), 'plist missing');
  // plutil -lint validates the plist XML/format.
  const out = execFileSync('plutil', ['-lint', plist], { encoding: 'utf8' });
  assert.match(out, /OK/);
  const body = fs.readFileSync(plist, 'utf8');
  assert.match(body, /com\.courrier\.reindex/);
  assert.match(body, /safe-db\.sh/);
  assert.match(body, /reindex/);
  assert.match(body, /StartCalendarInterval/);
});
