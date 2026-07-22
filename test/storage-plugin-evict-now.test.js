'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildEvictInvocation, runEvictNow } = require('../plugin/courrier-storage/lib/evict-now');

// The button must NOT spawn evict.sh from inside Mailspring's process tree:
// empirically (2026-07-23), quit_mailspring's pkill/pgrep in that context
// failed to see or kill the app, so eviction ran against a LIVE Mailspring.
// Routing through launchd (kickstart of the nightly job) gives the identical,
// clean execution context the 03:15 job uses — one audited path for both.

test('buildEvictInvocation kickstarts the nightly launchd job for this uid', () => {
  const inv = buildEvictInvocation(501);
  assert.equal(inv.cmd, 'launchctl');
  assert.deepEqual(inv.args, ['kickstart', 'gui/501/com.courrier.evict']);
});

test('runEvictNow kickstarts synchronously and reports success', () => {
  const calls = [];
  const fakeExec = (cmd, args, options) => { calls.push({ cmd, args, options }); };
  const r = runEvictNow({ execFileSync: fakeExec, uid: 501 });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'launchctl');
  assert.deepEqual(calls[0].args, ['kickstart', 'gui/501/com.courrier.evict']);
});

test('runEvictNow reports failure with guidance when the job is not loaded', () => {
  const r = runEvictNow({ execFileSync: () => { throw new Error('Could not find service'); }, uid: 501 });
  assert.equal(r.ok, false);
  assert.match(r.error, /enable-evict\.sh/);
});
