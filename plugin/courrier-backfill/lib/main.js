'use strict';
let controller = null;

function activate() {
  try {
    const { BackfillController } = require('./backfill-controller');
    controller = new BackfillController();
    controller.start(require('mailspring-exports'));
  } catch (e) {
    // A plugin fault must never crash Mailspring.
    console.error('[courrier-backfill] failed to activate:', e && e.message ? e.message : e);
  }
}

function deactivate() {
  try { if (controller) controller.stop(); } catch (e) { /* ignore */ }
  controller = null;
}

module.exports = { activate, deactivate };
