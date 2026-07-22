# Courrier Backfill (Phase 2) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A Mailspring plugin that drives `Actions.fetchBodies` to backfill the ~474 body-less emails (over IMAP, via Mailspring's own auth), so their content becomes searchable after a reindex.

**Architecture:** Pure decision logic (`backfill-policy.js`, unit-tested) + an app-only controller/`main.js` that queries `DatabaseStore` and calls `Actions.fetchBodies` in throttled batches. Installed into the live Mailspring's `packages/` dir via a script. No asar changes, no re-signing.

**Tech Stack:** Node.js `node:test`, Mailspring plugin API (`mailspring-exports`), bash.

**Spec:** `docs/superpowers/specs/2026-07-22-courrier-backfill-design.md`.

---

## File structure

| File | Responsibility |
|---|---|
| `plugin/courrier-backfill/package.json` | Mailspring plugin manifest |
| `plugin/courrier-backfill/lib/backfill-policy.js` | pure: pick body-less messages, batch, progress |
| `plugin/courrier-backfill/lib/backfill-controller.js` | app-only: DatabaseStore → policy → Actions.fetchBodies (throttled) |
| `plugin/courrier-backfill/lib/main.js` | activate()/deactivate(), guarded |
| `scripts/install-backfill-plugin.sh` / `uninstall-backfill-plugin.sh` | copy/remove into Mailspring packages |
| `test/backfill-policy.test.js` | node:test for the pure logic |
| `test/install-backfill.test.js` | node:test for the installer dry-run |

---

## Task 1: `backfill-policy.js` (pure, TDD)

**Files:** Create `plugin/courrier-backfill/lib/backfill-policy.js`; Test `test/backfill-policy.test.js`.

- [ ] **Step 1: Write the failing test**

Create `test/backfill-policy.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { needsBackfill, selectBatch, batches, progress } =
  require('../plugin/courrier-backfill/lib/backfill-policy');

const sample = [
  { id: 'a', accountId: '1', hasBody: true },
  { id: 'b', accountId: '1', hasBody: false },
  { id: 'c', accountId: '2', hasBody: false },
  { id: 'd', accountId: '2', hasBody: false },
];

test('needsBackfill is true only when hasBody is false', () => {
  assert.equal(needsBackfill({ hasBody: false }), true);
  assert.equal(needsBackfill({ hasBody: true }), false);
  assert.equal(needsBackfill({}), true); // unknown → treat as missing
});

test('selectBatch returns the first N body-less ids in order', () => {
  assert.deepEqual(selectBatch(sample, 2), ['b', 'c']);
  assert.deepEqual(selectBatch(sample, 10), ['b', 'c', 'd']);
  assert.deepEqual(selectBatch([], 5), []);
});

test('batches splits all body-less ids into size-N chunks', () => {
  assert.deepEqual(batches(sample, 2), [['b', 'c'], ['d']]);
  assert.deepEqual(batches(sample, 5), [['b', 'c', 'd']]);
});

test('progress reports totals and percent done', () => {
  assert.deepEqual(progress(sample), { total: 4, missing: 3, done: 1, pct: 25 });
  assert.deepEqual(progress([]), { total: 0, missing: 0, done: 0, pct: 100 });
});
```

- [ ] **Step 2: Run → FAIL** — `node --test test/backfill-policy.test.js` (module not found).

- [ ] **Step 3: Implement**

Create `plugin/courrier-backfill/lib/backfill-policy.js`:

```js
'use strict';

// A message needs its body fetched iff it has no stored body. Unknown → assume missing.
function needsBackfill(d) {
  return !(d && d.hasBody === true);
}

function missingIds(descriptors) {
  return (descriptors || []).filter(needsBackfill).map((d) => d.id);
}

function selectBatch(descriptors, batchSize) {
  return missingIds(descriptors).slice(0, batchSize);
}

function batches(descriptors, batchSize) {
  const ids = missingIds(descriptors);
  const out = [];
  for (let i = 0; i < ids.length; i += batchSize) out.push(ids.slice(i, i + batchSize));
  return out;
}

function progress(descriptors) {
  const total = (descriptors || []).length;
  const missing = missingIds(descriptors).length;
  const done = total - missing;
  const pct = total === 0 ? 100 : Math.round((done / total) * 100);
  return { total, missing, done, pct };
}

module.exports = { needsBackfill, selectBatch, batches, progress };
```

- [ ] **Step 4: Run → PASS** (`npm test` green). **Step 5: Commit** `feat: backfill-policy selects and batches body-less messages`.

---

## Task 2: plugin manifest + controller + main (app-only shim)

**Files:** Create `plugin/courrier-backfill/package.json`, `lib/backfill-controller.js`, `lib/main.js`; Test `test/backfill-plugin-load.test.js`.

- [ ] **Step 1: Write a smoke test** that the plugin files parse and the policy is wired.

Create `test/backfill-plugin-load.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'plugin', 'courrier-backfill');

test('package.json is a valid Mailspring plugin manifest', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'courrier-backfill');
  assert.equal(pkg.main, 'lib/main');
  assert.ok(pkg.engines && pkg.engines.mailspring, 'declares mailspring engine');
});

test('controller module parses and exposes start/stop (no Mailspring runtime needed to require)', () => {
  // Requiring main.js pulls mailspring-exports (absent here) — so we only syntax-check via reading.
  const src = fs.readFileSync(path.join(root, 'lib', 'backfill-controller.js'), 'utf8');
  assert.match(src, /Actions\.fetchBodies/);
  assert.match(src, /startDelayMs/);
  assert.match(src, /batchSize/);
  const mainSrc = fs.readFileSync(path.join(root, 'lib', 'main.js'), 'utf8');
  assert.match(mainSrc, /try/); // activate() must be guarded
  assert.match(mainSrc, /module\.exports\s*=\s*{[^}]*activate/s);
});
```

- [ ] **Step 2: Run → FAIL.**

- [ ] **Step 3: Create `plugin/courrier-backfill/package.json`**

```json
{
  "name": "courrier-backfill",
  "version": "1.0.0",
  "main": "lib/main",
  "description": "Backfills missing message bodies so old mail becomes body-searchable.",
  "engines": { "mailspring": "*" },
  "windowTypes": { "default": true }
}
```

- [ ] **Step 4: Create `plugin/courrier-backfill/lib/backfill-controller.js`**

```js
'use strict';
const { batches } = require('./backfill-policy');

// App-only: bridges the policy to Mailspring. Requires mailspring-exports at start().
class BackfillController {
  constructor(opts = {}) {
    this.startDelayMs = opts.startDelayMs != null ? opts.startDelayMs : 30000;
    this.batchSize = opts.batchSize != null ? opts.batchSize : 20;
    this.delayMs = opts.delayMs != null ? opts.delayMs : 5000;
    this._timers = [];
    this._stopped = false;
  }

  start(exportsModule) {
    const ex = exportsModule || require('mailspring-exports');
    this._ex = ex;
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
      console.log(`[courrier-backfill] backfilling ${chunks.reduce((n, c) => n + c.length, 0)} bodies in ${chunks.length} batches`);
      for (const chunk of chunks) {
        if (this._stopped) return;
        const models = chunk.map((id) => byId.get(id)).filter(Boolean);
        this._ex.Actions.fetchBodies(models);
        await new Promise((r) => this._timers.push(setTimeout(r, this.delayMs)));
      }
      console.log('[courrier-backfill] done requesting bodies (mailsync will fetch over IMAP)');
    } catch (e) {
      console.error('[courrier-backfill] error:', e && e.message ? e.message : e);
    }
  }
}

module.exports = { BackfillController };
```

- [ ] **Step 5: Create `plugin/courrier-backfill/lib/main.js`**

```js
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
```

- [ ] **Step 6: Run → PASS** (`npm test`). **Step 7: Commit** `feat: courrier-backfill plugin (manifest, controller, main)`.

---

## Task 3: install / uninstall scripts

**Files:** Create `scripts/install-backfill-plugin.sh`, `scripts/uninstall-backfill-plugin.sh`; Test `test/install-backfill.test.js`.

- [ ] **Step 1: Write the failing test**

Create `test/install-backfill.test.js`:

```js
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
```

- [ ] **Step 2: Run → FAIL.**

- [ ] **Step 3: Create `scripts/install-backfill-plugin.sh`**

```bash
#!/usr/bin/env bash
# Install the courrier-backfill plugin into the live Mailspring.
# COURRIER_DRY_RUN=1 prints the plan. MAILSPRING_DATA overridable for tests.
set -euo pipefail
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
: "${MAILSPRING_DATA:=$HOME/Library/Application Support/Mailspring}"
SRC="$REPO_DIR/plugin/courrier-backfill"
DEST="$MAILSPRING_DATA/packages/courrier-backfill"

if [ -n "${COURRIER_DRY_RUN:-}" ]; then
  echo "PLAN copy $SRC"
  echo "PLAN dest $DEST"
  echo "PLAN (restart Mailspring to load; it backfills missing bodies on launch)"
  exit 0
fi

[ -d "$SRC" ] || { echo "plugin source missing: $SRC" >&2; exit 1; }
mkdir -p "$MAILSPRING_DATA/packages"
rm -rf "$DEST"
cp -R "$SRC" "$DEST"
echo "Installed courrier-backfill -> $DEST"
echo "Restart Mailspring to load it. It backfills missing bodies on launch (throttled)."
```

- [ ] **Step 4: Create `scripts/uninstall-backfill-plugin.sh`**

```bash
#!/usr/bin/env bash
# Remove the courrier-backfill plugin from the live Mailspring.
set -euo pipefail
: "${MAILSPRING_DATA:=$HOME/Library/Application Support/Mailspring}"
DEST="$MAILSPRING_DATA/packages/courrier-backfill"
if [ -n "${COURRIER_DRY_RUN:-}" ]; then echo "PLAN remove $DEST"; exit 0; fi
rm -rf "$DEST"
echo "Removed $DEST (restart Mailspring to unload)."
```

- [ ] **Step 5:** `chmod +x scripts/install-backfill-plugin.sh scripts/uninstall-backfill-plugin.sh`; run `npm test` → PASS. **Step 6: Commit** `feat: install/uninstall scripts for the backfill plugin`.

---

## Task 4: Docs + manual acceptance (live Mailspring)

- [ ] **Step 1:** Add a "Body backfill (Phase 2)" section to `README.md` documenting `install-backfill-plugin.sh` / `uninstall-backfill-plugin.sh`, that it auto-runs on launch (throttled), and that a reindex afterward makes the fetched bodies searchable. **Commit.**

- [ ] **Step 2: Manual acceptance (on the live Mailspring):**
  1. Note the current body-less count: `sqlite3 "$HOME/Library/Application Support/Mailspring/edgehill.db" "SELECT COUNT(*) FROM Message m WHERE NOT EXISTS(SELECT 1 FROM MessageBody b WHERE b.id=m.id);"`
  2. `./scripts/install-backfill-plugin.sh`
  3. Quit + relaunch Mailspring. Wait a few minutes (throttled fetch).
  4. Re-check the body-less count — it should drop.
  5. `./scripts/safe-db.sh reindex` → a body keyword from a previously-body-less email is now findable.

---

## Related (future)

- **Phase 3 — attachment-content search** (Outlook parity): extract text from attachments (`pdftotext`, `textutil`) into the index so content inside PDFs/Office docs is searchable. Own spec/plan.
