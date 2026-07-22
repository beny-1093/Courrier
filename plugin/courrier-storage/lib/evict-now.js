'use strict';

// The button must NOT spawn evict.sh from inside Mailspring's process tree.
// Empirically (2026-07-23): a bash detach-spawned from the renderer could not
// see or signal the Mailspring app — quit_mailspring's pkill/pgrep both missed
// it — so the "offline-only" check false-passed and eviction ran against a
// LIVE Mailspring. launchctl kickstart runs the already-installed nightly job
// (com.courrier.evict) under launchd: the identical, clean execution context
// the 03:15 run uses, with launchd's own logging (.backups/evict.log).
function buildEvictInvocation(uid) {
  return { cmd: 'launchctl', args: ['kickstart', `gui/${uid}/com.courrier.evict`] };
}

function runEvictNow(deps) {
  const execFileSync = (deps && deps.execFileSync) || require('node:child_process').execFileSync;
  const uid = deps && deps.uid != null ? deps.uid : process.getuid();
  const inv = buildEvictInvocation(uid);
  try {
    execFileSync(inv.cmd, inv.args, { stdio: 'ignore' });
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error:
        'Could not start the eviction job — is it installed? Run scripts/enable-evict.sh once, ' +
        'or run scripts/evict.sh --apply from a terminal. (' + (e && e.message ? e.message : e) + ')',
    };
  }
}

module.exports = { buildEvictInvocation, runEvictNow };
