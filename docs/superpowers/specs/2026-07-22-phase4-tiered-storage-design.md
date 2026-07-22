# Phase 4 — Tiered Storage + Search-Everything — Design & Recon

**Status:** Approved approach (option 1). User wants: cap local storage (default 4 GB, configurable),
a Storage settings module (per-inbox + attachment usage viz, cap control, "Evict now" button),
automatic nightly eviction + button-triggered eviction, and still be able to search evicted mail.

**Target:** the live Mailspring (main branch). Reuses the offline `safe-db.sh reindex` envelope.

## The chosen approach (better than literal cloud search)

Facts about this mailbox: searchable *text* is tiny (~10–20 MB — the FTS index already holds it);
the disk hog is **attachments (452 MB)**, bodies are ~14 MB. So:

- **Keep a COMPLETE lightweight text index locally** → every email stays instantly searchable forever.
- **Evict only the heavy raw content** (attachment files + full HTML bodies) beyond the cap.
- **On open, Mailspring re-fetches** the body/attachment from the server on demand ("cloud access" on open, not on search).

This gives cap + search-everything-fast + cloud-on-open. Literal server-side search (user's option 4) is a
**follow-up** once this is built (see §"Option 4" below) — but note it's largely unnecessary if the local
text index stays complete.

## ⚠️ Safety gate (DO THIS FIRST, before building eviction)

Eviction deletes real local mail (recoverable from server). **Unverified risk:** does Mailspring re-fetch a
body/attachment when you open an email whose content was deleted *externally*, or does `mailsync` short-circuit
on an internal "already downloaded" flag? **Verify empirically on the LIVE Mailspring before building eviction:**
1. Pick one recent downloaded message id: `sqlite3 edgehill.db "SELECT id FROM MessageBody LIMIT 1"`.
2. Quit Mailspring, `DELETE FROM MessageBody WHERE id=?` (on a BACKED-UP copy or with rollback ready), also
   remove its attachment dir, relaunch.
3. Open that email in Mailspring; watch for a network re-fetch and the body/attachment reappearing (mailsync log).
If it re-fetches → eviction is viable. If not → report back; eviction would need a Message download-state
column reset (unknown) or is not viable without native changes.

## Recon findings (Mailspring 1.19.1 source — do NOT re-investigate)

### A. Preferences UI (feasible)
- Register a tab in a plugin `activate()`: `PreferencesUIStore.registerPreferencesTab(new PreferencesUIStore.TabItem({ tabId, displayName, componentClassFn:()=>require('./storage-tab').default, order }))`; unregister in `deactivate()`. Example: `internal_packages/category-mapper/lib/main.js:7-15`. Store: `src/flux/stores/preferences-ui-store.js:47-99`.
- The tab component auto-receives `config` (get/set/toggle) + `configSchema` props and re-renders on any config change (`src/components/config-prop-container.js:28-62`, `internal_packages/preferences/lib/preferences-root.js:54-63`).
- Declare persisted settings by exporting a `config` object from the plugin's main module → namespaced under the package name (`src/package.js:38-39`; e.g. `storage.capMB`). Read/write via `AppEnv.config.get/set/observe`.
- Component kit has **no** chart/bar/progress widget — render usage bars with plain CSS/SVG (Appearance tab renders custom sliders/divs: `internal_packages/preferences/lib/tabs/preferences-appearance.js:24-32`). Number input must be custom (`config-schema-item.js` only renders object/enum/boolean). "Evict now" button = `<div className="btn" onClick=...>` (pattern: `preferences-general.js:41-44,70`).
- mailspring-exports gives: `PreferencesUIStore`, `Actions`, `localized`, `AppEnv`, `DatabaseStore`, `Message`, `File`, `Account`.

### B. Server/IMAP search is DEAD CODE
- `src/services/search/search-query-backend-imap.js` and `performRemoteSearch()` exist but are **never called** (`search-query-subscription.js:63-64` stub). No UI toggle. Reviving needs native mailsync changes — **don't**.
- Extension hook (for option 4 later): a plugin registers a component with `{ role: 'SearchBarResults' }` exposing `observeThreadIdsForQuery(query)` → Rx Observable of thread ids; `performExtensionSearch` merges them (`search-query-subscription.js:65-77`). **Constraint:** merged results must be Thread rows that still exist locally — so KEEP Thread/Message metadata rows on eviction (we do).
- With the complete-local-text-index approach, evicted emails stay in the normal `ThreadSearch` index, so **local search already finds them** — the SearchBarResults hook is only needed if we later drop text from the index too.

### C. Eviction mechanics
- JS opens edgehill.db **READ-ONLY** (`database-store.js:76`, `database-agent.js:13`); `inTransaction()` throws. So eviction MUST be an **offline better-sqlite3 script run while Mailspring is quit** (like reindex).
- Body is `MessageBody(id, value)`, 1:1 with Message via id. Deleting the MessageBody row → the LEFT JOIN yields null → `Message.body === null` (`query.js:219-221`); the Message row's `data` JSON (snippet/subject/participants/date) is untouched, so **the email still lists**.
- Opening → `MessageStore._fetchMissingBodies` filters `body===null` → `Actions.fetchBodies` → `mailsync-bridge.js:418-426` `need-bodies` → mailsync re-fetches (subject to the §safety gate).
- **Evict body + attachments TOGETHER** (deleting only the file but keeping the body means open won't null the body → no re-fetch → attachment lost). Attachment files: `files/<lc0:2>/<lc2:4>/<lc>/*` where `lc = File.id.toLowerCase()` (`attachment-store.js:239-240`); the only existing file deleter is `_deleteFile` (drafts only, `:379-391`) — no existing cap/purge mechanism.

### D. Storage accounting (SQL)
- Per-account **body bytes**: `SELECT m.accountId, COUNT(mb.id) bodyCount, SUM(LENGTH(CAST(mb.value AS BLOB))) bodyBytes FROM MessageBody mb JOIN Message m ON m.id=mb.id WHERE mb.value IS NOT NULL GROUP BY m.accountId;` (MessageBody has no accountId; `LENGTH(CAST(... AS BLOB))` for true bytes).
- Per-account **attachment bytes (logical)**: `SELECT accountId, COUNT(*) fileCount, SUM(COALESCE(json_extract(CAST(data AS TEXT),'$.size'),0)) bytes FROM File GROUP BY accountId;` (File has no `size` column; size is in the `data` JSON blob).
- Per-account **attachment bytes (on-disk, authoritative reclaimable)**: `SELECT id, accountId FROM File;` then in Node sum `fs.statSync` of everything in `files/<lc0:2>/<lc2:4>/<lc>/` per accountId (prefer `du` of the leaf dir over reconstructing safeDisplayName).
- **Oldest-first eviction candidates**: `SELECT m.id, m.accountId, m.date, LENGTH(CAST(mb.value AS BLOB)) bodyBytes FROM Message m JOIN MessageBody mb ON mb.id=m.id WHERE mb.value IS NOT NULL ORDER BY m.date ASC LIMIT :batch;` — `Message.date` is Unix **seconds** (`attribute-datetime.js`). Walk accumulating until `currentUsage - cap` is freed; optionally scope per-account.
- Account id→email: `SELECT id, data FROM Account;` → `JSON.parse(data).emailAddress`.
- Total footprint header: `size(edgehill.db)+size(-wal) + du(files/)`.

## Components to build

1. **`src/reindex/text-cache`** — persist each message's stripped body text + each attachment's extracted text
   (keyed by message id / File.id) in a cache table (or a sidecar `courrier-text.db`), populated during reindex.
   The reindexer uses the local file/body when present, else the cache — so search survives eviction.
2. **`scripts/evict.sh` + `src/reindex/evict.js`** — offline (Mailspring quit), backed-up, `--dry-run` default:
   compute usage; delete oldest body+attachment beyond cap; keep headers + text cache. Wire into the nightly job.
3. **`plugin/courrier-storage/`** — Mailspring Preferences plugin: "Storage" tab with per-inbox + attachment
   usage bars, a cap `<input>` (writes `courrier-storage.capMB`), and an "Evict now" button (triggers the offline
   evict — likely via `ipcRenderer`/a helper, since eviction needs Mailspring quit; design the trigger carefully).

## Option 4 (follow-up, after Phase 4)
Literal server-side search of mail beyond the local cap: implement a `SearchBarResults` role plugin whose
`observeThreadIdsForQuery` does IMAP SEARCH (or queries an exported cold index) and emits local Thread ids.
Only needed if we later stop keeping the complete local text index. Do NOT revive the dead `search-query-backend-imap.js`.
