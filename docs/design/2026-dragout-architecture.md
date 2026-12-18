# courrier-dragout — architecture + red-team review

Design for "drag an email out of the app into a Finder folder, with attachments".
Three parallel recon agents over Mailspring 1.19.1, then an adversarial review.

**Verdict: GO-WITH-CHANGES**, gated on one empirical spike (F10 below).

Key established facts:
- 1.19.1 already ships `GetMessageRFC2822Task`; the bundled `mailsync` implements
  `performRemoteGetMessageRFC2822`. It fetches the TRUE original RFC822 from the
  server (headers + body + attachments) — never hand-synthesise MIME.
- This works as a **pure plugin**; no `app.asar` patching is required.
- A plugin **cannot** `require('@electron/remote')` — see `lib/app-require.js`.

---
# RED TEAM — courrier-dragout design review (Mailspring 1.19.1 target)

`ASAR/` = `/private/tmp/claude-501/-Users-benyacoubyassine-Documents-my-apps-tools/84f971b7-d9e3-442e-abb6-3bdd98266f2a/scratchpad/audit/asar`
`REPO/` = `~/Documents/my_apps&tools/Courrier`

## 0. Verification pass — what the researchers got right

I opened every load-bearing citation. These check out **verbatim** and should not be re-litigated:

- `ASAR/internal_packages/thread-list/lib/thread-list.js:68-79` — `_onDragItems` exactly as quoted, including the dead `dataTransfer.dragEffect = 'move'` typo at `:74` and the two keys `mailspring-threads-data` / `mailspring-accounts=…`. `_onDragEnd` is a no-op at `:80`.
- `ASAR/src/components/multiselect-list.js:21-32` (`_onDragStart`), `:218-234` (`itemIdAtPoint` / `itemsForMouseEvent`). The "grabbed row already in selection → whole selection; otherwise just that row, selection unchanged" semantics is real. Reading the selection store instead of the payload **is** a bug.
- `ASAR/src/components/list-tabular.js:75-76` — `draggable` + `onDragStart` are on the single `div.list-rows`, not per row.
- `ASAR/internal_packages/account-sidebar/lib/sidebar-item.js:145-171` — `onDrop` → `receiveThreadIds`; `shouldAcceptDrop` reads `dataTransfer.types` and parses accounts out of the *type name*.
- `ASAR/src/flux/tasks/get-message-rfc2822-task.js` — the class body is `constructor(data={}){super(data)}` and it adds exactly `messageId` + `filepath` to `Task.attributes`. `Task.Status.Complete='complete'`, `Cancelled='cancelled'` (`task.js:40-44`).
- `ASAR/internal_packages/message-list/lib/message-controls.js:46-67` — `_onShowOriginal` is exactly `new GetMessageRFC2822Task({messageId, accountId, filepath}) → Actions.queueTask → await TaskQueue.waitForPerformRemote`, with no status check, no error check, no fs check, and a **fixed reused path** `temp/<message.id>`.
- `ASAR/src/flux/stores/task-queue.js:19-39, 51-59` — the waiter leak is real (`this._waitingForRemote.filter(...)` result discarded); `waitForPerformRemote` has no reject and no timeout; the deferred path matches against `_completed`, which is `[Complete, Cancelled]`. (Note the *fast* path at `:52-54` requires `Complete` — the two paths disagree, which is why you must check `status` yourself.)
- `ASAR/src/flux/mailsync-bridge.js:278-287` (`sendMessageToAccount` shows a modal and **returns** with no client), `:247-249` (`clients()`), `:381-392` (three synchronous throws, incl. `!task.accountId`), `:199-202` (secondary windows never register the `queueTask` listener).
- mailsync binary (`/Applications/Mailspring.app/Contents/Resources/app.asar.unpacked/mailsync`): `performRemoteGetMessageRFC2822`, `Message not found for RFC2822 fetch`, `Unable to fetch rfc2822 for message`, `performRemoteGetMessageRFC2822 - null data`, `cleanupOldTasksAtRuntime` — all present. Failure leaves the file **absent**, not empty.
- `ASAR/src/components/attachment-items.js:149-163` — the `DownloadURL` drag-out precedent is real, guarded by `fs.existsSync`, with no `preventDefault`.
- React/react-dom **16.9.0** (`ASAR/package.json`, `ASAR/node_modules/react-dom/package.json`) → `dragstart` delegated at `document`, bubble. A `window` bubble listener therefore runs after Mailspring's. Correct.
- `grep -rn startDrag ASAR/src ASAR/internal_packages` → **zero hits**. `EmlUtils` → zero hits in 1.19.1. Both confirmed.
- `ASAR/internal_packages/message-list/lib/message-list.js:230` uses `key={message.id}`, no `data-message-id`; `message-item.js:99-118` `MessageHeaderStatus` / `MessageFooterStatus` really do expose `{message, thread, detailedHeaders}`.
- Electron Framework strings: `'icon' parameter is required`, `Must specify either 'file' or 'files' option`, `Argument must be a file path or a NativeImage`, `com.apple.pasteboard.promised-file-url`, `DownloadURL`, `DragDownloadFile`, `beginDraggingSessionWithItems` — all present.
- `REPO/plugin/courrier-dragout/lib/drag-data.js` and `eml-name.js` do exist; `REPO/src/reindex/evict.js:124,:135` deletes `MessageBody` rows and `fs.rmSync`s the attachment dir together. Message rows survive eviction, so `GetMessageRFC2822Task` still works on evicted mail — the researchers' rejection of a local fallback is correct and I endorse it.

Now the attacks.

---

## F1 — BLOCKER (correctness + privacy): `prefetchFocused()` deterministically stages the WRONG thread's mail

**Flaw.** Researcher 3's backbone pairs two stores that are guaranteed to disagree:

```js
const thread = FocusedContentStore.focused('thread');   // NEW thread
const messages = MessageStore.items();                  // still the OLD thread's
byThread.set(thread.id, messages.filter(...).map(ensureEml));
```

`FocusedContentStore` triggers via `triggerAfterAnimationFrame` (`ASAR/src/flux/stores/focused-content-store.js:144`, ~16 ms). `MessageStore._onFocusChanged` **debounces by 100 ms** (`ASAR/src/flux/stores/message-store.js:152-165`), then `_onApplyFocusChange` sets `_items = []; _itemsLoading = true` (`:166-180`) and only `_fetchFromCache()` (`:242-264`, an async DB query) repopulates them.

So this is not an occasional race — the plugin's listener *always* runs in the window where `MessageStore` still holds the previous thread's items. The map ends up `newThreadId → oldThread's messages`, and nothing ever corrects it because the plugin never listens to `MessageStore`.

**Why it bites.** The user clicks thread B, drags thread B to Finder, and receives thread A's `.eml` — a different email, with its attachments, under thread B's subject-derived filename. That is silent cross-message disclosure into a folder the user may then share. It is also undetectable: the file opens fine, it's just the wrong message.

**Fix.** Never join across stores. Either (a) drive off `MessageStore` alone — `MessageStore.listen(...)`, read `MessageStore.thread()` and `MessageStore.items()` in the same tick, and bail while `MessageStore.itemsLoading()` is true (`:86-88`); or, preferred, (b) resolve per-threadId from the thread list itself: `ThreadListStore.dataSource().getById(threadId).__messages` (`ASAR/internal_packages/thread-list/lib/thread-list-data-source.js:46-52`), which is by construction the messages *of that thread*. Regardless: store `{threadId, messageId, filepath}` triples and, at `dragstart`, assert `entry.threadId === payloadThreadId` before handing anything to Finder. A cheap identity check at the point of export is the only thing that makes this class of bug non-fatal.

---

## F2 — BLOCKER (regression): the multi-select `startDrag` branch silently kills drag-to-folder for multi-select

**Flaw.** Researcher 3's handler:

```js
if (ready.length === 1) { setData('DownloadURL', …); return; }
const icon = iconImage(); if (!icon) return;
event.preventDefault();
remote().getCurrentWebContents().startDrag({ files: ready, icon });
```

There is no gate on intent or destination. Any drag of ≥2 staged threads becomes a native OS file drag. The sidebar's `shouldAcceptDrop`/`onDrop` (`sidebar-item.js:145-171`) is HTML5-only, and after `preventDefault` no `dragenter`/`dragover`/`drop` is ever dispatched in-page.

**Why it bites.** "Select 8 threads, drag them onto Archive/a folder in the sidebar" is *the* bulk gesture in Mailspring. This design breaks exactly that, for exactly the multi-select case, with no error and no visual difference until the user notices the threads never moved. The task brief explicitly forbids breaking the internal drag; this design breaks it in its most-used form.

**Fix.** The file-drag branch must be *opt-in per gesture*. Two acceptable shapes:
- **Modifier gate**: only take over when `event.altKey` (Option) is held at `dragstart`. Unmodified drags are never touched — no `preventDefault`, no extra dataTransfer keys, byte-identical to today. Advertise it in a menu item ("Drag with ⌥ to export as .eml").
- **Dedicated handle**: a `ComponentRegistry.register(…, {role:'MessageHeaderStatus'})` element in the message pane (`message-item.js:114-118` hands you `props.message`), which owns its own `draggable`/`onDragStart` and competes with nothing.

Ship the handle first (zero risk), the modifier second. Never both branches unconditional.

---

## F3 — BLOCKER (runtime crash on first use): `require('@electron/remote')` does not resolve from a user-dir package

**Flaw.** `ASAR/src/app-env.js:34-35` registers exactly one path with `app-module-path`: `<resourcePath>/src/global`. `app-module-path`'s `Module._nodeModulePaths` override (`ASAR/node_modules/app-module-path/lib/index.js:31-40`) appends only that. `@electron/remote` lives at `<resourcePath>/node_modules/@electron/remote` (v2.1.2, confirmed present), which is not reachable by Node's walk-up from `~/Library/Application Support/Mailspring/packages/…`.

I proved this offline (harness under `…/scratchpad/rt/`, replicating `addPath('<asar>/src/global')` and requiring from a fake plugin dir):

```
'mailspring-exports' : <asar>/src/global/mailspring-exports.js
'@electron/remote'   : ERR MODULE_NOT_FOUND
resolve-with-paths   : <asar>/node_modules/@electron/remote/renderer/index.js
```

`message-controls.js:36,48` gets away with the bare require **only because it lives inside the asar**.

**Why it bites.** Researcher 1's message-view sketch and researcher 2's `eml-source.js` `stagingRoot()` both use the bare `require('@electron/remote')`. Every drag throws immediately. Two of the three designs are dead on arrival.

**Fix.** One shared helper, used everywhere:

```js
const p = require('path');
let _remote = null;
function remote() {
  if (_remote) return _remote;
  const { resourcePath } = AppEnv.getLoadSettings();
  _remote = require(require.resolve('@electron/remote',
    { paths: [p.join(resourcePath, 'node_modules')] }));
  return _remote;
}
```
`require('electron')` (for `nativeImage`) is fine anywhere — Electron short-circuits it in `Module._resolveFilename`. My harness can't test that (plain Node), so treat it as the one item to confirm on the first spike.

---

## F4 — HIGH: the async/sync tension is **not** dissolved; the DownloadURL "lazy promise" advantage is claimed but unused

**Flaw.** Researcher 3's central argument is that `DownloadURL` is a *promise* resolved at drop time, so the file need not exist at `dragstart`. But their own code gates on it existing:

```js
if (e.ready && fs.existsSync(e.filepath)) ready.push(e.filepath);
if (!ready.length) return;
```

The decision point is `dragstart` either way. And it **has to be**: if you set `DownloadURL` optimistically and the fetch hasn't landed when Finder asks for the promised file, `DragDownloadFile` fails and the user gets nothing or a stub, with no error surface and no way to retry. So the lazy-resolution property buys you a few hundred milliseconds of slack on an operation that takes 0.2–10 s — not a mechanism change.

**Why it bites.** The honest characterisation is: **this feature is 100% "prefetch succeeded, or nothing happens."** Combined with F1 and F5, the realistic first-run experience is a dead drag with no feedback — the exact "user releases over the folder and no file appears" failure the brief asked me to hunt for. It is not caused by late `startDrag`; it is caused by the staging cache almost never being warm for the row actually grabbed.

**Fix.** Stop pretending the gesture can be made reliable, and make the miss *legible*:
1. Keep prefetch, but trigger it correctly (F5).
2. When nothing is staged at `dragstart`, do nothing to the drag (internal behaviour intact) **and** kick off the fetch, then show a one-line `Actions.postNotification`-style hint: "Preparing message for export — drag again in a moment."
3. Ship a non-drag path that always works: a thread-list / message-list context-menu item **"Save as .eml…"** that awaits the task with a spinner. That is the reliable deliverable; drag is the fast path on top of it. Without this, a cold-cache user concludes the feature is broken.

---

## F5 — HIGH: the prefetch trigger doesn't cover the gesture it's meant to serve

**Flaw.** Three compounding mistakes:

1. `prefetchFocused()` only ever stages the **focused** thread. Dragging an *unselected* row stages nothing — and per `multiselect-list.js:223-234` that drag doesn't touch selection *or* focus, so no prefetch is ever triggered for it.
2. Multi-select of 10 threads focuses one; nine are unstaged. The multi-file `startDrag` path — the one that also breaks drag-to-folder (F2) — will therefore usually fire with a *partial* file set, silently exporting a subset.
3. `onMouseDown → prefetchFocused()` prefetches the **previous** focus. `MultiselectList` selects on `onClick` (`multiselect-list.js:31-42`), which fires after `mousedown`. So the mousedown "warm-up" warms the wrong thread — and, via F1, then mislabels it.

**Fix.** Prefetch from the row under the cursor at `mousedown`, replicating `itemsForMouseEvent`:

```js
const id = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-item-id]')?.dataset.itemId;
const ids = ThreadListStore.dataSource().selection.ids().includes(id)
  ? ThreadListStore.dataSource().selection.ids() : (id ? [id] : []);
```
This is the only trigger that provably matches what `dragstart` will report. Also prefetch on selection change (`ListSelection` via the data source), not on `FocusedContentStore` — see F6.

---

## F6 — HIGH (privacy / directly fights this fork's reason to exist): unbounded full-message staging in `$TMPDIR`

**Flaw.** `FocusedContentStore.listen(prefetchFocused)` fires on `Actions.setFocus` **and** `Actions.setCursorPosition` (`focused-content-store.js:62-75, 141-142`). Arrow-keying down an inbox queues a `GetMessageRFC2822Task` per message per thread. Each task is a **full IMAP download of the entire message including every attachment**, written in the clear to `$TMPDIR/courrier-dragout/<rand>/…`. There is no size cap, no count cap, no LRU, no per-message ceiling. Retention is 60 minutes, swept only on `activate`, a 15-minute interval, and `deactivate`; quit inside the window leaves everything on disk indefinitely (macOS's own tmp reaper is days-scale).

**Why it bites.** `REPO/src/reindex/evict.js:124,:135` deletes `MessageBody` rows and `fs.rmSync`s attachment directories to hold a user-set cap. This plugin would silently re-download and re-materialise exactly those bytes, outside `computeUsage()`'s accounting, triggered by *browsing*. A user who set a 4 GB cap can be pushed hundreds of MB over it by arrowing through a mailing list with PDF attachments. It also re-establishes an at-rest copy of mail the user deliberately purged locally. And it's per-keystroke IMAP traffic on a metered/slow link.

Directory/file modes are also unset: `fs.mkdirSync(dir,{recursive:true})` gives 0755 and mailsync's write is likely 0644. `$TMPDIR` is per-user 0700 so this is defence-in-depth rather than a live hole, but there is no reason not to close it.

**Fix.**
- **Do not prefetch on focus or cursor at all.** Stage only on `mousedown` over a thread-list row (F5), i.e. only when the user has physically grabbed something.
- Hard caps: at most **5** staged messages, at most **25 MB** total, and skip any message whose `message.files` sizes sum above ~10 MB (`ASAR/src/flux/models/message.js:220-222`) — those go to the "Save as .eml…" path instead.
- `fs.mkdirSync(root, {recursive:true, mode:0o700})`; after the size/shape verification, `fs.chmodSync(filepath, 0o600)`.
- Retention **10 minutes**, not 60. Sweep on `activate`, on a 2-minute interval, on `deactivate`, and on `AppEnv.onBeforeUnload`. Additionally delete a specific staged file on a 60-second timer started at `dragend` (safe: `dragend` fires on the non-`preventDefault` DownloadURL path, and 60 s is far past Finder's copy for a capped-size file). Never delete synchronously in `dragend`.
- Sweep-all (no age gate) at `activate` is safe and correct — nothing can be in flight before the window has activated packages.

---

## F7 — MEDIUM: hangs and false successes around `waitForPerformRemote`

All three hang paths are real and confirmed. Restating tightly so the implementer treats them as mandatory:

- **No client for the account** → `sendMessageToAccount` (`mailsync-bridge.js:278-287`) pops `AppEnv.showErrorDialog` and returns; the task never enters the Task table; `waitForPerformRemote` never settles. Mid-drag modal + permanent hang. **Pre-check `AppEnv.mailsyncBridge.clients()[message.accountId]` before queueing** so the user gets your message, not Mailspring's modal.
- **`!task.accountId`** throws *synchronously inside the Reflux dispatch* (`:390-392`) — it escapes an `await` try/catch if `queueTask` is outside the try. Pass `message.accountId` explicitly and keep `queueTask` inside the try.
- **Retryable/offline** keeps the task in `remote` status; **`cleanupOldTasksAtRuntime`** can DELETE the completed row inside the 150 ms Rx throttle window. Both hang forever. **`Promise.race` with a 30 s timeout is not optional.**
- **Resolution ≠ success.** Check `finished.status === 'complete'` **and** `finished.error == null` **and** `fs.statSync(path).size > 32` **and** the first bytes match `/^[\x21-\x39\x3b-\x7e]+:/`. Upstream's `_onShowOriginal` checks none of these — do not use it as a template.
- The waiter leak (`task-queue.js:24-39`) stops mattering once F6's caps land, but it's another reason never to queue per hovered/focused row.
- Nothing creates the destination directory — `mkdirSync` before queueing, or you get "status complete, error null, no file."

---

## F8 — MEDIUM: stale-file hazard and cache invalidation

Failure leaves the target **absent**, so the danger is a *stale* file, not an empty one. Researcher 2's per-fetch random directory closes the path-reuse hole (upstream's fixed `temp/<message.id>` at `message-controls.js:48` is the anti-pattern), and the `.part` + `renameSync` is stronger than researcher 3's write-in-place — **adopt researcher 2's version**; the two sketches contradict each other and the implementer must not average them.

Remaining gap: the cache is keyed on `messageId` with no expiry, so a re-synced message serves a stale export for the life of the window. Fix: store `stagedAt`, treat entries older than 10 minutes as absent, and sweep-all at `activate`.

---

## F9 — MEDIUM: `DownloadURL` URL construction is wrong for `#`, and `eml-name.js` has three gaps

`'file://' + encodeURI(fp)` — `encodeURI` does **not** escape `#`. `REPO/plugin/courrier-dragout/lib/eml-name.js:17` strips `[/?<>\\:*|"]` but **not** `#`, while Mailspring's own `illegalPathCharactersRegexp` (`ASAR/src/regexp-utils.js`) *does* include `#`. Subject `Re: #1234 invoice` → filename containing `#` → the URL truncates at the fragment → wrong or missing promised file. A literal `%` in a subject gets double-encoded by the same route.

**Fix.** Build the URL as `require('url').pathToFileURL(filepath).href` — correct for `#`, `%`, spaces, and non-ASCII. Separately, in `emlFilename`: add `#` and `%` to the strip set; guard a leading `.` (dotfile, invisible in Finder) by prefixing `_`; truncate by code point (not `substring(0,80)`, which splits surrogate pairs in emoji subjects) and re-run the trailing-`[.\s]+` strip after truncating; NFC-normalise; byte-cap at 255 UTF-8 bytes. `eml-name.js` already sanitises *before* the empty check (correct, and better than 1.21.0's `services/eml-utils.js:5-14`, which empty-checks first and can produce `.eml` or `___.eml`) — keep that ordering. `uniqueName`'s injected `exists` should be fed a `Set` of names used **in this drag only**; never probe the destination folder (you can't see it, and macOS already offers Keep Both / Replace / Skip).

---

## F10 — HIGH: the whole single-file path rests on an **unverified** assumption

The design's most attractive property — additive `DownloadURL`, no `preventDefault`, internal drag untouched — depends on Chromium's `file://` file-promise actually delivering a file into Finder in **this** Electron 41.0.2 build. The evidence offered is "`attachment-items.js:149-163` ships it." Shipping code is not working code; a silently-rotted drag-out is precisely the kind of thing that survives in a codebase for years. I confirmed the *machinery* is compiled in (`com.apple.pasteboard.promised-file-url`, `DragDownloadFile`, `download_metadata` all present in the framework binary) but I cannot confirm behaviour without running the app, which I was told not to touch.

**Fix — do this before writing any plugin code.** In the already-running instance: open a message with an attachment, drag the attachment chip into a Finder folder. If a real file lands, the `DownloadURL` path is live and F2's modifier gate is only needed for multi-select. **If nothing lands, `startDrag` is the only mechanism, and the modifier gate becomes mandatory for every case, single-message included.** Do not build a two-mechanism design until this one-minute test is answered.

---

## F11 — MEDIUM (product): `.eml` does not satisfy "opens and is **editable**"

The stated goal is a file that "opens and is editable, WITH its attachments included." `GetMessageRFC2822Task` gives you archival fidelity — original headers, DKIM, Received chain, original transfer encodings, all attachments — which is the right artefact and the reason the local-fallback idea must stay rejected (`evict.js:124,:135` removes exactly the inputs a fallback would need, and `File` carries only `filename/size/contentType/contentId`, so any synthesis is a re-encoding masquerading as an original).

But a `.eml` double-clicked on macOS opens read-only in Mail.app. It is a plain-text file, so it is editable *in a text editor*, which may be all the user meant. **Confirm the intent before shipping.** If "editable" genuinely means "opens in a word processor and can be edited," `.eml` is the wrong deliverable and no amount of drag engineering fixes it — that would be a `.rtf`/`.pdf` export, a different feature.

---

## F12 — Correction to a stated premise: the icon is required, non-emptiness is not enforced

The brief says `startDrag` "requires a non-empty icon." Half true. In the shipped framework binary: `'icon' parameter is required` and `Argument must be a file path or a NativeImage` are present verbatim; **`Must specify non-empty 'icon' option` is absent**. An empty `NativeImage` will not throw — it flows into `setDraggingFrame:contents:` and yields a zero-size drag proxy. Still ship a real 64×64 PNG and assert `!img.isEmpty()` (`nativeImage.createFromPath` returns an empty image on failure and never throws, and a relative path silently fails) — but the failure mode is "invisible drag," not an exception, which is harder to notice in testing.

---

## F13 — 1.21.0-only API leakage check (clean, with one exception)

Everything cited as 1.19.1 exists in 1.19.1 at the given lines. The **only** 1.21.0-only items that appear anywhere in the research are correctly flagged as such: `services/eml-utils.js` / `EmlUtils.defaultEmlFilename`, `_onDownloadEml`, and the thread-list bulk save-as-eml. `grep EmlUtils` over the 1.19.1 tree returns zero hits — `REPO/plugin/courrier-dragout/lib/eml-name.js` correctly inlines it. `dataTransfer.dragEffect` (1.19.1 `:74`) vs `dropEffect` (1.21.0) is a real and harmless difference. **No `app.asar` patching is required for anything in the corrected plan** — `ASAR/src/package-manager.js:26` loads `<configDirPath>/packages`, outside the sealed resources and the `ElectronAsarIntegrity` hash.

---

# VERDICT

**GO-WITH-CHANGES — but NO-GO on the design as written**, and gated on the F10 spike.

The *source of truth* (`GetMessageRFC2822Task`) is right, the *listener placement* (`window`, bubble) is right, the *payload reading* (`mailspring-threads-data`) is right, and it is achievable as a pure plugin with no asar patching. But three of the design's decisions are shipping-blockers: it silently exports the wrong message (F1), it silently breaks multi-select drag-to-folder (F2), and it crashes on first use in two of the three sketches (F3). A fourth (F6) turns casual browsing into unbounded re-download of the exact bytes this fork exists to evict.

---

# MINIMAL CORRECTED ARCHITECTURE

1. **Spike first (15 min, no code).** Drag an attachment chip out of the running app into a Finder folder. Record whether a file lands. If yes → single-file path uses `DownloadURL`. If no → `startDrag` only, and step 8's modifier gate applies to every drag. Also confirm `require('electron').nativeImage` resolves from a user-dir package.

2. **`lib/remote.js`** — the resolver from F3 (`require.resolve('@electron/remote',{paths:[resourcePath/node_modules]})`), memoised, try/catch'd. Nothing else in the plugin may `require('@electron/remote')`.

3. **`lib/eml-name.js`** — patch per F9: add `#` and `%` to the strip set, leading-dot guard, code-point-safe truncation with a post-truncate trailing-`[.\s]` strip, NFC normalise, 255-byte cap. Keep the existing sanitise-before-empty-check ordering.

4. **`lib/eml-source.js`** — researcher 2's module, with its `.part` + `renameSync`, per-fetch random staging dir, `mkdirSync(root,{recursive:true,mode:0o700})`, `chmodSync(file,0o600)` after verification, the `clients()` pre-check, the 30 s `Promise.race` timeout, and the triple check (`status==='complete'` && `!error` && `stat.size>32` && header-shape regex). Add `stagedAt` and treat entries >10 min old as absent.

5. **`lib/stage.js` — the cache, with caps.** `Map<messageId, {threadId, filepath, ready, stagedAt}>`. Enforce: ≤5 entries, ≤25 MB total, skip messages whose `message.files` sizes sum >10 MB. Every entry records the `threadId` it was staged for.

6. **Staging trigger — `mousedown` on the thread list only.** Replicate `itemsForMouseEvent` (F5): `elementFromPoint → closest('[data-item-id]')`; if that id is in `dataSource.selection.ids()` use the whole selection, else just that id. For each threadId, resolve messages **from that thread** via `ThreadListStore.dataSource().getById(threadId).__messages` (guarded `|| []`, falling back to `DatabaseStore.findAll(Message).where({threadId}).order(date.descending())` — no `.include(body)`), filter `draft` and `isHidden()`, take the newest. **Never** listen to `FocusedContentStore`, and **never** read `MessageStore.items()` alongside a `FocusedContentStore` thread (F1, F6).

7. **`dragstart` listener — `window`, bubble, wrapped in try/catch, never throws.** Bail unless `dataTransfer.types` includes `mailspring-threads-data`. Parse via the existing `drag-data.js`. For each payload threadId, accept a staged entry **only if `entry.threadId === threadId`** (F1's export-time identity check). Never call `setDragImage` (it would clobber `thread-list.js:75-76`).

8. **Export branch — gated.**
   - **Unmodified drag:** do nothing. No `preventDefault`, no `stopPropagation`, no extra keys. Internal drag-to-folder is byte-identical to today. If nothing was staged, fire the fetch and post a one-line "Preparing…" hint (F4).
   - **`event.altKey` held:** single ready file → additive `setData('DownloadURL', 'message/rfc822:' + basename + ':' + pathToFileURL(fp).href)`, still no `preventDefault` (internal drop survives). Multiple ready files → `preventDefault()` + `remote().getCurrentWebContents().startDrag({files, icon})` with a non-empty `nativeImage` from an absolute path. If the spike in step 1 failed, use `startDrag` for the single-file case too.

9. **Message-pane handle (independent, zero-risk, ship it even if 8 slips).** `ComponentRegistry.register(DragOutHandle, {role:'MessageHeaderStatus'})`; `this.props.message` is the exact `Message` (`message-item.js:114-118`). Own `draggable` + `WebkitUserDrag:'element'` + `onDragStart`; no competing drop consumer in that pane, so `preventDefault` + `startDrag` there breaks nothing.

10. **Always-works fallback:** a context-menu **"Save as .eml…"** on the thread list and message list that awaits `emlForMessage` with visible progress and writes to a user-chosen path. This is the reliable deliverable; drag is the accelerator.

11. **Lifecycle.** `activate()`: sweep-all (no age gate), start a 2-minute interval sweep, register the `mousedown` and `dragstart` listeners. `dragend`: schedule a 60 s delete of that entry (never synchronous). `deactivate()` and `AppEnv.onBeforeUnload`: sweep with a 10-minute cutoff. Package shape copies `REPO/plugin/courrier-storage/package.json` (`main: "lib/main"`, `engines.mailspring: "*"`, `windowTypes: {default:true}`), plain CommonJS, `React.createElement` only, no build step.

12. **Acceptance tests before calling it done.** (a) Drag 5 selected threads to a sidebar folder — they move. (b) Drag one unselected row to a sidebar folder — it moves. (c) Click thread A, click thread B, ⌥-drag B to Finder — the file is B's message (this is the F1 regression test; run it 10× at speed). (d) Turn off Wi-Fi, ⌥-drag — no file, one visible notice, no modal, no hang, internal drag still works. (e) Arrow-key through 50 messages — `$TMPDIR/courrier-dragout` stays empty. (f) ⌥-drag a message with a 40 MB attachment — routed to "Save as .eml…", not staged. (g) Subject `Re: #12 100% done` — file lands with a sane name and correct bytes.