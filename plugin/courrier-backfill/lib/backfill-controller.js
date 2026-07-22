'use strict';
const { batches } = require('./backfill-policy');

// App-only: bridges the policy to Mailspring. Requires mailspring-exports at start().
class BackfillController {
  constructor(opts = {}) {
    // Gentle defaults; overridable via opts or COURRIER_BACKFILL_* env for tuning/testing.
    const env = (typeof process !== 'undefined' && process.env) || {};
    const num = (v, d) => (v != null && v !== '' && !isNaN(+v) ? +v : d);
    this.startDelayMs = opts.startDelayMs != null ? opts.startDelayMs : num(env.COURRIER_BACKFILL_START_MS, 30000);
    this.batchSize = opts.batchSize != null ? opts.batchSize : num(env.COURRIER_BACKFILL_BATCH, 20);
    this.delayMs = opts.delayMs != null ? opts.delayMs : num(env.COURRIER_BACKFILL_DELAY_MS, 5000);
    this._timers = [];
    this._stopped = false;
  }

  start(exportsModule) {
    this._ex = exportsModule || require('mailspring-exports');
    this._timers.push(setTimeout(() => this._run(), this.startDelayMs));
  }

  stop() {
    this._stopped = true;
    this._timers.forEach(clearTimeout);
    this._timers = [];
  }

  async _run() {
    if (this._stopped) return;
    const { DatabaseStore, Message } = this._ex;
    try {
      // Load messages with their body joined so body===null marks a missing body.
      const messages = await DatabaseStore.findAll(Message)
        .include(Message.attributes.body).limit(10000);
      const descriptors = messages.map((m) => ({ id: m.id, accountId: m.accountId, hasBody: m.body !== null }));
      const byId = new Map(messages.map((m) => [m.id, m]));
      const chunks = batches(descriptors, this.batchSize);
      if (chunks.length === 0) { console.log('[courrier-backfill] nothing to backfill'); return; }
      const totalMissing = chunks.reduce((n, c) => n + c.length, 0);
      console.log(`[courrier-backfill] backfilling ${totalMissing} bodies in ${chunks.length} batches`);
      for (const chunk of chunks) {
        if (this._stopped) return;
        const models = chunk.map((id) => byId.get(id)).filter(Boolean);
        this._ex.Actions.fetchBodies(models);
        await new Promise((r) => this._timers.push(setTimeout(r, this.delayMs)));
      }
      console.log('[courrier-backfill] done requesting bodies (mailsync fetches over IMAP)');
    } catch (e) {
      console.error('[courrier-backfill] error:', e && e.message ? e.message : e);
    }
  }
}

module.exports = { BackfillController };
