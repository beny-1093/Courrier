# Courrier Backfill (Phase 2) — Design

**Status:** Approved (design agreed in brainstorming; trigger = auto-on-launch, self-healing).
**Target:** the **live** Mailspring (`/Applications/Mailspring.app` + `~/Library/Application Support/Mailspring`). The separate-app packaging is abandoned — macOS refuses to run Mailspring's notarized `mailsync` from any copy, so all work lands on the real install.

## 1. Goal

Make the **~474 emails (42%) that have no locally-stored body** searchable by content. Mailspring fetches message bodies lazily (only when a message is opened), so old/unopened mail has no body in `MessageBody` and is invisible to body-keyword search. This plugin drives Mailspring to fetch those missing bodies over IMAP, using Mailspring's own authenticated `mailsync` — then Phase 1's reindex makes the new content searchable. This closes the biggest gap to Outlook-quality search (Outlook eagerly downloads full content; Mailspring doesn't).

## 2. Why a plugin (verified against Mailspring 1.19.1 source)

- Mailspring loads user plugins from `<configDir>/packages/` (`package-manager.js:26`) — no asar surgery, no re-signing, survives upgrades, and runs on the real notarized app (JS, not a native binary).
- `Actions.fetchBodies(messages)` (`actions.js:71`) is the exact trigger: `mailsync-bridge.js:418` groups by account and sends `{type:'need-bodies', ids}` to `mailsync`, which fetches over IMAP with existing auth and writes `MessageBody`. The app already uses this for the message you open (`message-store.js:269`); we apply it to the backlog.
- A missing body means `Message.body === null` (the `MessageBody` JoinedData row is absent).

## 3. Architecture

```
Mailspring launch → plugin activate() → controller queries DatabaseStore for Messages
  → backfill-policy: pick body-less, split into batches → per batch: Actions.fetchBodies(batch), wait
  → mailsync fetches over IMAP → writes MessageBody → repeat until none missing → idle
Later: ./scripts/safe-db.sh reindex indexes the new bodies → body-searchable
```

The plugin only fills `MessageBody` (inside the running app); it does **not** reindex (reindex needs Mailspring quit — Phase 1). The two never run at once: backfill by day, reindex when you run it / nightly.

## 4. Components

Plugin lives in the repo at `plugin/courrier-backfill/`, installed to `~/Library/Application Support/Mailspring/packages/courrier-backfill/`.

### 4.1 `plugin/courrier-backfill/package.json`
- Mailspring plugin manifest: `name: "courrier-backfill"`, `version`, `main: "lib/main"`, `engines: { "mailspring": "*" }`, `windowTypes: { default: true }`.

### 4.2 `plugin/courrier-backfill/lib/backfill-policy.js` — pure, unit-tested
- **Purpose:** all decision logic, no Mailspring deps → tested with `node:test` against plain data.
- **Interface:**
  - `needsBackfill(descriptor)` → bool: a message needs backfill iff `hasBody === false`.
  - `selectBatch(descriptors, batchSize)` → the first `batchSize` descriptors (by id) that need backfill.
  - `batches(descriptors, batchSize)` → array of id-batches for all that need backfill.
  - `progress(descriptors)` → `{ total, missing, done, pct }`.
- Descriptor shape: `{ id, accountId, hasBody }`.

### 4.3 `plugin/courrier-backfill/lib/backfill-controller.js` — app-only shim
- **Purpose:** bridge the policy to Mailspring. Queries `DatabaseStore` for `Message`s (paged, `.include(Message.attributes.body)`), maps to descriptors (`hasBody = m.body !== null`), and for each batch calls `Actions.fetchBodies(messageModels)` then waits `delayMs`. Stops when none missing or on `stop()`.
- **Throttling (gentle defaults, overridable):** `startDelayMs = 30000` (let the app settle/connect after launch), `batchSize = 20`, `delayMs = 5000`. ~474 bodies ≈ ~24 batches ≈ ~2 min of light fetching; `mailsync` paces the IMAP.
- **Interface:** `start(mailspring)` / `stop()`. Depends on `mailspring-exports` (`DatabaseStore`, `Message`, `Actions`).
- **Visibility:** a console log at start/finish and a single "backfill complete" notification via `Actions` (unobtrusive).

### 4.4 `plugin/courrier-backfill/lib/main.js`
- `activate()` → `require` mailspring-exports, construct the controller, `start()`. **Fully wrapped in try/catch** — a plugin fault must never crash Mailspring.
- `deactivate()` → `stop()`.

### 4.5 `scripts/install-backfill-plugin.sh` / `uninstall-backfill-plugin.sh`
- install: copy `plugin/courrier-backfill/` → `~/Library/Application Support/Mailspring/packages/courrier-backfill/` (idempotent; `COURRIER_DRY_RUN=1` prints the plan; `MAILSPRING_DATA` overridable for tests).
- uninstall: remove that dir.

## 5. Idempotent & self-healing

Re-queries each launch, so it resumes automatically and catches future gaps. Bodies that can't be fetched (deleted server-side) stay missing and are retried next launch — a per-message skip-list is a possible later refinement (omitted; YAGNI).

## 6. Error handling

- `activate()` guarded — a fault logs and no-ops, never breaks the mail client.
- `Actions.fetchBodies` unavailable / API drift on a Mailspring upgrade → controller catches, logs, stops (Phase 0 version-pinning reduces this risk).
- `mailsync` fetch failures (server-side deletions, transient network) → those bodies stay null, retried next launch. Tolerate.
- The plugin never writes the DB directly (mailsync owns `MessageBody` writes) → cannot corrupt.

## 7. Testing

- **Unit (node:test):** `backfill-policy.js` — `needsBackfill`, `selectBatch` (size/order), `batches` (counts, only body-less), `progress` (math, empty case).
- **App-only (manual acceptance, on the live Mailspring):**
  1. `./scripts/install-backfill-plugin.sh` → plugin dir present in Mailspring packages.
  2. Restart Mailspring → after a couple of minutes, `MessageBody` count rises toward `Message` count; the body-less count (currently ~474) falls.
  3. `./scripts/safe-db.sh reindex` → a body keyword from a previously-body-less email becomes findable.
  4. `./scripts/uninstall-backfill-plugin.sh` → removed.

## 8. Risks & mitigations

| Risk | Mitigation |
|---|---|
| IMAP fetch load | Gentle throttle (start delay, batch 20, 5s gap); `mailsync` paces the actual fetch |
| Some bodies un-fetchable | Tolerated, retried next launch |
| Mailspring API drift on upgrade | `activate()` try/catch fails safe; version-pinning |
| Plugin destabilizes the app | No direct DB writes; fully guarded activate; easy uninstall |
| Backfill runs unwanted | Auto-on-launch was chosen; uninstall script removes it in one step |

## 9. Sequence

1. This spec → plan → build (`backfill-policy` TDD; plugin shell + installer; manual acceptance on live Mailspring).
2. Run it on the live Mailspring; watch the body-less count fall; reindex; confirm previously-invisible mail is searchable.
3. **Phase 3 (future, for Outlook parity):** extract *attachment text* (`pdftotext`/`textutil`) into the index so content inside PDFs/Office docs is searchable — the remaining Outlook-search advantage.
