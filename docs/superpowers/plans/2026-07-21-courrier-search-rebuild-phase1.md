# Courrier Search Rebuild — Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild Mailspring's `ThreadSearch` full-text index in place from the complete local mail data — every message body in a thread, all participant email addresses, and attachment filenames — so the native Mailspring search bar actually finds emails, behind a quit→backup→verify→rollback safety envelope and a nightly refresh.

**Architecture:** A small Node.js reindexer (pure helper functions + one better-sqlite3 orchestration module) rewrites the `ThreadSearch` FTS5 table offline while Mailspring is closed. It preserves the exact table name, column list, `rowid`, and `content_id` so Mailspring's read-only search JOIN and native `mailsync` writes keep working. A bash safety wrapper handles process-quit, backup, verification, rollback, and relaunch. A launchd job runs the safe reindex nightly.

**Tech Stack:** Node.js 22 (built-in `node:test` runner, `node:assert`), `better-sqlite3` (bundles a modern SQLite with FTS5), bash, launchd.

**Spec:** `docs/superpowers/specs/2026-07-21-courrier-search-rebuild-design.md` (read §4.1, §4.2, §4.4, §6, §9, §13 before starting).

**Scope note:** This plan is Phase 1 only. Phase 0 (disable auto-update, retire the auto-reapply daemon, display-only "Courrier" rebrand) and Phase 2 (IMAP backfill of the 476 body-less emails) are **separate plans** — see "Related plans" at the end. Phase 1 stands alone and delivers the search fix.

---

## Ground truth (verified against the real mailbox — do not re-derive)

- `ThreadSearch` schema today: `fts5(tokenize='porter unicode61', content_id UNINDEXED, subject, to_, from_, categories, body)`. **Recreate with the exact same columns/order**, changing only the tokenizer.
- `ThreadSearch.rowid == Thread.rowid` and `ThreadSearch.content_id == Thread.id` for every row. **Both must be preserved** or Mailspring cannot link a search hit back to a thread.
- Only native `mailsync` writes `ThreadSearch`; the JS layer opens the DB read-only. An offline rebuild is safe (spec §13).
- `Thread(rowid, id, subject, data, ...)`; `Message(id, threadId, data, date, ...)`; `MessageBody(id, value)` where `value` is **HTML** and `MessageBody.id == Message.id`; 476 of 1127 messages have **no** `MessageBody` row (tolerate NULL).
- `Message.data` is JSON: participants under keys `from`/`to`/`cc`/`bcc` = arrays of `{email, name}` (`email` always present, `name` optional → fall back to email); attachments under `files` = array of `{filename, contentType, messageId, ...}`.
- `Thread.data` is JSON containing `folders: [{path, role}]` and `labels: [{name}]` (used for the `categories` column). The top-level `Thread.participants` column is empty — read participants from messages.
- Attachment filenames come from `Message.data.files[]`, **not** from a join to the `File` table.

## File structure (what each file owns)

| File | Responsibility |
|---|---|
| `package.json` | add `better-sqlite3` dep + `test` script (modify) |
| `src/reindex/strip-html.js` | pure: HTML → search plaintext |
| `src/reindex/participants.js` | pure: `Message.data` → sender/recipient token strings |
| `src/reindex/build-content.js` | pure: a thread + its messages → one FTS row object |
| `src/reindex/reindex.js` | better-sqlite3: recreate `ThreadSearch` + populate it |
| `src/reindex/verify.js` | better-sqlite3 (read-only): integrity + preservation + golden queries |
| `test/helpers/fixture-db.js` | build a deterministic temp edgehill-like DB for tests |
| `test/strip-html.test.js` … `test/verify.test.js` | one test file per unit |
| `scripts/reindex.js` | CLI: run reindex+verify on a DB path (default: live DB) |
| `scripts/safe-db.sh` | envelope: quit→backup→reindex→verify→(rollback on fail)→relaunch |
| `launchd/com.courrier.reindex.plist` | nightly schedule |
| `scripts/enable-reindex.sh` / `scripts/disable-reindex.sh` | load/unload the daemon |
| `README.md` | document the search-rebuild workflow (modify) |

---

## Task 1: Project test scaffolding + fixture DB

**Files:**
- Modify: `package.json`
- Create: `test/helpers/fixture-db.js`
- Test: `test/fixture-db.test.js`

- [ ] **Step 1: Add dependency and test script to `package.json`**

Replace the file contents with:

```json
{
  "name": "courrier",
  "version": "0.1.0",
  "description": "Version-pinned, search-first Mailspring distribution (Pro unlocks + search rebuild)",
  "private": true,
  "scripts": {
    "test": "node --test"
  },
  "dependencies": {
    "@electron/asar": "^4.0.0",
    "better-sqlite3": "^11.8.0"
  }
}
```

- [ ] **Step 2: Install**

Run: `npm install`
Expected: `better-sqlite3` compiles and installs; `node -e "require('better-sqlite3')"` prints nothing and exits 0.

- [ ] **Step 3: Write the fixture-DB helper**

Create `test/helpers/fixture-db.js`:

```js
'use strict';
const Database = require('better-sqlite3');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Builds a temp on-disk SQLite file shaped like Mailspring's edgehill.db,
// seeded with a deterministic scenario, and returns its path.
// Scenario:
//   Thread A (t:A), 3 messages:
//     m1 body "hello world"                       (participant yassine@byconsulting.co -> client@example.fr)
//     m2 body "the secret pineapple codeword"     (deep-in-thread keyword)
//     m3 no body, one attachment "facture2024.pdf"
//   Thread B (t:B), 1 message "unrelated banana"
//   Original ThreadSearch seeded to mimic "today": only m1's body indexed for A.
function makeFixtureDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-fixture-'));
  const dbPath = path.join(dir, 'edgehill.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE Thread (id TEXT PRIMARY KEY, subject TEXT, data TEXT);
    CREATE TABLE Message (id TEXT PRIMARY KEY, threadId TEXT, data TEXT, date INTEGER);
    CREATE TABLE MessageBody (id TEXT PRIMARY KEY, value TEXT);
    CREATE VIRTUAL TABLE ThreadSearch USING fts5(
      tokenize='porter unicode61', content_id UNINDEXED, subject, to_, from_, categories, body);
  `);

  const threadData = JSON.stringify({
    folders: [{ path: 'INBOX', role: 'inbox' }],
    labels: [{ name: 'Clients' }],
  });
  db.prepare('INSERT INTO Thread(id, subject, data) VALUES(?,?,?)')
    .run('t:A', 'Devis facture 2024', threadData);
  db.prepare('INSERT INTO Thread(id, subject, data) VALUES(?,?,?)')
    .run('t:B', 'Random note', JSON.stringify({ folders: [], labels: [] }));

  const from = [{ email: 'yassine@byconsulting.co', name: 'Yassine Ben Yacoub' }];
  const to = [{ email: 'client@example.fr', name: 'Le Client' }];
  const mkMsg = (id, extra) => JSON.stringify(Object.assign({ from, to, cc: [], bcc: [] }, extra));

  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('m1', 't:A', mkMsg('m1', {}), 1);
  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('m2', 't:A', mkMsg('m2', {}), 2);
  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('m3', 't:A', mkMsg('m3', {
      files: [{ filename: 'facture2024.pdf', contentType: 'application/pdf', messageId: 'm3' }],
    }), 3);
  // Thread B has its own distinct participants (must NOT overlap Thread A's,
  // so participant-address searches resolve to a single thread).
  db.prepare('INSERT INTO Message(id, threadId, data, date) VALUES(?,?,?,?)')
    .run('m4', 't:B', JSON.stringify({
      from: [{ email: 'news@banana.org', name: 'Banana News' }],
      to: [{ email: 'reader@banana.org', name: 'Reader' }],
      cc: [], bcc: [],
    }), 1);

  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)')
    .run('m1', '<html><body><p>hello world</p></body></html>');
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)')
    .run('m2', '<div>the secret <b>pineapple</b> codeword</div>');
  // m3 intentionally has NO MessageBody row (attachment-only).
  db.prepare('INSERT INTO MessageBody(id, value) VALUES(?,?)')
    .run('m4', '<p>unrelated banana</p>');

  // Seed "today's" search index: only m1's plaintext for thread A, mapped to A's rowid/id.
  const aRow = db.prepare('SELECT rowid FROM Thread WHERE id = ?').get('t:A');
  db.prepare(`INSERT INTO ThreadSearch(rowid, content_id, subject, to_, from_, categories, body)
              VALUES(?,?,?,?,?,?,?)`)
    .run(aRow.rowid, 't:A', 'Devis facture 2024', 'Le Client', 'Yassine Ben Yacoub', 'INBOX', 'hello world');

  db.close();
  return dbPath;
}

module.exports = { makeFixtureDb };
```

- [ ] **Step 4: Write a test that the fixture is well-formed**

Create `test/fixture-db.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { makeFixtureDb } = require('./helpers/fixture-db');

test('fixture has the expected tables and seed rows', () => {
  const db = new Database(makeFixtureDb(), { readonly: true });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM Thread').get().c, 2);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM Message').get().c, 4);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM MessageBody').get().c, 3);
  // "today" cannot find the deep keyword:
  const hits = db.prepare("SELECT content_id FROM ThreadSearch WHERE ThreadSearch MATCH 'pineapple'").all();
  assert.equal(hits.length, 0);
  db.close();
});
```

- [ ] **Step 5: Run the test**

Run: `npm test`
Expected: PASS (1 test). Confirms fixture builds and reproduces the "search can't find it today" gap.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json test/helpers/fixture-db.js test/fixture-db.test.js
git commit -m "chore: add better-sqlite3, node:test scaffolding, and fixture DB"
```

---

## Task 2: `stripHtml` — HTML body → search plaintext

**Files:**
- Create: `src/reindex/strip-html.js`
- Test: `test/strip-html.test.js`

- [ ] **Step 1: Write the failing test**

Create `test/strip-html.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { stripHtml } = require('../src/reindex/strip-html');

test('returns empty string for null/empty', () => {
  assert.equal(stripHtml(null), '');
  assert.equal(stripHtml(''), '');
});

test('removes tags but keeps word text', () => {
  assert.equal(stripHtml('<div>the secret <b>pineapple</b> codeword</div>'),
    'the secret pineapple codeword');
});

test('drops script and style content entirely', () => {
  assert.equal(stripHtml('<style>.x{color:red}</style><p>hi</p><script>alert(1)</script>'), 'hi');
});

test('decodes common and numeric entities', () => {
  assert.equal(stripHtml('caf&#233; &amp; th&eacute;&nbsp;time'), 'café & thé time');
});

test('inserts a space at block boundaries so words do not merge', () => {
  assert.equal(stripHtml('<p>foo</p><p>bar</p>'), 'foo bar');
});

test('strips HTML comments including a > inside and MSO conditionals', () => {
  assert.equal(stripHtml('<p>hello</p><!-- a comment with > inside --> <p>world</p>'), 'hello world');
  assert.equal(stripHtml('<!--[if gte mso 9]><xml>junk</xml><![endif]-->real text'), 'real text');
});

test('inline tags do not split words (Outlook-style markup)', () => {
  assert.equal(stripHtml('wo<span>rd</span>hi'), 'wordhi');
  assert.equal(stripHtml('<span>He</span><span>llo</span> <span>Wor</span><span>ld</span>'), 'Hello World');
});

test('block tags still separate adjacent text', () => {
  assert.equal(stripHtml('<td>a</td><td>b</td>'), 'a b');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test test/strip-html.test.js`
Expected: FAIL — cannot find module `../src/reindex/strip-html`.

- [ ] **Step 3: Write the implementation**

Create `src/reindex/strip-html.js`:

```js
'use strict';

const NAMED = {
  '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>',
  '&quot;': '"', '&#39;': "'", '&apos;': "'", '&eacute;': 'é',
};

// Block-level tags become a space (word boundary); inline tags are removed
// with no space so runs split across inline markup (e.g. Outlook <span>s) rejoin.
const BLOCK_TAGS = /<\/?(br|hr|p|div|li|tr|td|th|thead|tbody|caption|h[1-6]|table|ul|ol|dl|dt|dd|blockquote|pre|section|article|header|footer|nav|aside|main|address|figure)\b[^>]*>/gi;

function stripHtml(input) {
  if (!input) return '';
  let s = String(input);
  // Remove comments first (incl. Outlook/MSO conditionals and any '>' inside the
  // comment body) so their contents don't leak into the indexed text.
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(BLOCK_TAGS, ' ');
  s = s.replace(/<[^>]+>/g, '');
  s = s.replace(/&nbsp;|&amp;|&lt;|&gt;|&quot;|&#39;|&apos;|&eacute;/g, (m) => NAMED[m]);
  s = s.replace(/&#(\d+);/g, (_, n) => safeCodePoint(parseInt(n, 10)));
  s = s.replace(/&#x([0-9a-fA-F]+);/g, (_, n) => safeCodePoint(parseInt(n, 16)));
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function safeCodePoint(n) {
  try { return String.fromCodePoint(n); } catch (_) { return ' '; }
}

module.exports = { stripHtml };
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test test/strip-html.test.js`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add src/reindex/strip-html.js test/strip-html.test.js
git commit -m "feat: stripHtml turns HTML bodies into search plaintext"
```

---

## Task 3: `extractParticipants` — message JSON → sender/recipient tokens

**Files:**
- Create: `src/reindex/participants.js`
- Test: `test/participants.test.js`

- [ ] **Step 1: Write the failing test**

Create `test/participants.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { extractParticipants, contactToTokens } = require('../src/reindex/participants');

test('contactToTokens keeps name and email; drops redundant name', () => {
  assert.equal(contactToTokens({ email: 'a@b.co', name: 'Al' }), 'Al a@b.co');
  assert.equal(contactToTokens({ email: 'a@b.co', name: 'a@b.co' }), 'a@b.co');
  assert.equal(contactToTokens({ email: 'a@b.co' }), 'a@b.co');
  assert.equal(contactToTokens({}), '');
});

test('from comes from data.from; to merges to+cc+bcc', () => {
  const data = {
    from: [{ email: 'y@byconsulting.co', name: 'Yassine' }],
    to: [{ email: 'client@example.fr', name: 'Le Client' }],
    cc: [{ email: 'boss@example.fr' }],
    bcc: [],
  };
  const { from, to } = extractParticipants(data);
  assert.deepEqual(from, ['Yassine y@byconsulting.co']);
  assert.deepEqual(to, ['Le Client client@example.fr', 'boss@example.fr']);
});

test('missing arrays are tolerated', () => {
  const { from, to } = extractParticipants({});
  assert.deepEqual(from, []);
  assert.deepEqual(to, []);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test test/participants.test.js`
Expected: FAIL — cannot find module.

- [ ] **Step 3: Write the implementation**

Create `src/reindex/participants.js`:

```js
'use strict';

function contactToTokens(p) {
  if (!p || !p.email) return '';
  const name = p.name && p.name !== p.email ? String(p.name).trim() : '';
  return `${name} ${p.email}`.trim();
}

function extractParticipants(messageData) {
  const d = messageData || {};
  const from = (d.from || []).map(contactToTokens).filter(Boolean);
  const to = [].concat(d.to || [], d.cc || [], d.bcc || [])
    .map(contactToTokens).filter(Boolean);
  return { from, to };
}

module.exports = { extractParticipants, contactToTokens };
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test test/participants.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/reindex/participants.js test/participants.test.js
git commit -m "feat: extractParticipants builds sender/recipient search tokens"
```

---

## Task 4: `buildThreadContent` — thread + messages → one FTS row

**Files:**
- Create: `src/reindex/build-content.js`
- Test: `test/build-content.test.js`

- [ ] **Step 1: Write the failing test**

Create `test/build-content.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildThreadContent } = require('../src/reindex/build-content');

const thread = {
  rowid: 7,
  id: 't:A',
  subject: 'Devis facture 2024',
  data: JSON.stringify({ folders: [{ path: 'INBOX', role: 'inbox' }], labels: [{ name: 'Clients' }] }),
};
const messages = [
  { id: 'm1', data: { from: [{ email: 'y@byconsulting.co', name: 'Yassine' }], to: [{ email: 'client@example.fr' }] }, body: '<p>hello world</p>' },
  { id: 'm2', data: { from: [{ email: 'y@byconsulting.co', name: 'Yassine' }] }, body: '<div>the secret pineapple codeword</div>' },
  { id: 'm3', data: { files: [{ filename: 'facture2024.pdf', contentType: 'application/pdf' }] }, body: null },
];

test('preserves rowid and content_id from the thread', () => {
  const row = buildThreadContent(thread, messages);
  assert.equal(row.rowid, 7);
  assert.equal(row.content_id, 't:A');
  assert.equal(row.subject, 'Devis facture 2024');
});

test('body concatenates every message and appends attachment tokens', () => {
  const row = buildThreadContent(thread, messages);
  assert.match(row.body, /hello world/);
  assert.match(row.body, /pineapple/);          // deep-in-thread message
  assert.match(row.body, /facture2024\.pdf/);   // attachment filename
});

test('from_/to_ carry names and full email addresses, de-duplicated', () => {
  const row = buildThreadContent(thread, messages);
  assert.match(row.from_, /y@byconsulting\.co/);
  assert.match(row.to_, /client@example\.fr/);
  assert.equal(row.from_.match(/y@byconsulting\.co/g).length, 1); // deduped across m1+m2
});

test('categories come from thread folders and labels', () => {
  const row = buildThreadContent(thread, messages);
  assert.match(row.categories, /INBOX/);
  assert.match(row.categories, /Clients/);
});

test('malformed thread.data does not throw', () => {
  const row = buildThreadContent(Object.assign({}, thread, { data: 'not json' }), messages);
  assert.equal(row.categories, '');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test test/build-content.test.js`
Expected: FAIL — cannot find module.

- [ ] **Step 3: Write the implementation**

Create `src/reindex/build-content.js`:

```js
'use strict';
const { stripHtml } = require('./strip-html');
const { extractParticipants } = require('./participants');

// thread: { rowid, id, subject, data(raw JSON string) }
// messages: [{ id, data(parsed object), body(raw HTML string|null) }]
function buildThreadContent(thread, messages) {
  const fromSet = new Set();
  const toSet = new Set();
  const bodyParts = [];
  const fileParts = [];

  for (const m of messages) {
    const { from, to } = extractParticipants(m.data);
    from.forEach((x) => fromSet.add(x));
    to.forEach((x) => toSet.add(x));
    const text = stripHtml(m.body);
    if (text) bodyParts.push(text);
    for (const f of (m.data && m.data.files) || []) {
      if (f && f.filename) fileParts.push(f.filename);
      if (f && f.contentType) fileParts.push(f.contentType);
    }
  }

  let categories = '';
  try {
    const td = thread.data ? JSON.parse(thread.data) : {};
    const folders = (td.folders || []).map((f) => `${f.path || ''} ${f.role || ''}`.trim());
    const labels = (td.labels || []).map((l) => (l && l.name) || '');
    categories = folders.concat(labels).filter(Boolean).join(' ').trim();
  } catch (_) {
    categories = '';
  }

  return {
    rowid: thread.rowid,
    content_id: thread.id,
    subject: thread.subject || '',
    from_: Array.from(fromSet).join(' '),
    to_: Array.from(toSet).join(' '),
    categories,
    body: bodyParts.concat(fileParts).join(' \n '),
  };
}

module.exports = { buildThreadContent };
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test test/build-content.test.js`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/reindex/build-content.js test/build-content.test.js
git commit -m "feat: buildThreadContent assembles one enriched FTS row per thread"
```

---

## Task 5: `reindex` — recreate and populate `ThreadSearch` in place

**Files:**
- Create: `src/reindex/reindex.js`
- Test: `test/reindex.test.js`

- [ ] **Step 1: Write the failing test**

Create `test/reindex.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { reindex } = require('../src/reindex/reindex');
const { makeFixtureDb } = require('./helpers/fixture-db');

function matchIds(db, expr) {
  return db.prepare('SELECT content_id FROM ThreadSearch WHERE ThreadSearch MATCH ?')
    .all(expr).map((r) => r.content_id);
}

test('reindex reports one FTS row per thread', () => {
  const dbPath = makeFixtureDb();
  const stats = reindex(dbPath);
  assert.equal(stats.threads, 2);
  assert.equal(stats.rows, 2);
  assert.equal(stats.messagesSeen, 4);
  assert.equal(stats.missingBodies, 1); // m3 has no MessageBody
});

test('deep-in-thread keyword becomes findable (primary coverage win)', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const db = new Database(dbPath, { readonly: true });
  assert.deepEqual(matchIds(db, 'pineapple'), ['t:A']);   // was 0 before
  db.close();
});

test('attachment filename and participant address are findable', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const db = new Database(dbPath, { readonly: true });
  assert.deepEqual(matchIds(db, 'facture2024'), ['t:A']);
  assert.deepEqual(matchIds(db, 'byconsulting'), ['t:A']);
  // A term containing '.' must be phrase-quoted for FTS5 (bare "example.fr" is a
  // syntax error). Mailspring's own query builder quotes terms; the raw test query
  // must do the same.
  assert.deepEqual(matchIds(db, '"example.fr"'), ['t:A']);
  db.close();
});

test('rowid and content_id are preserved (result linking intact)', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const db = new Database(dbPath, { readonly: true });
  const linked = db.prepare(
    'SELECT COUNT(*) c FROM ThreadSearch ts JOIN Thread t ON t.rowid = ts.rowid AND t.id = ts.content_id'
  ).get().c;
  assert.equal(linked, 2);
  db.close();
});

test('new tokenizer is applied', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const db = new Database(dbPath, { readonly: true });
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name='ThreadSearch'").get().sql;
  assert.match(sql, /remove_diacritics 2/);
  db.close();
});

test('reindex is idempotent (second run keeps counts stable)', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const stats = reindex(dbPath);
  assert.equal(stats.rows, 2);
});

// Safety-critical: the rebuild runs against the user's ONLY ThreadSearch copy.
// A failure anywhere in the transaction must roll back the DROP+CREATE+inserts.
test('a failure during rebuild rolls back, leaving the original index intact', () => {
  const dbPath = makeFixtureDb();
  const snapshot = () => {
    const db = new Database(dbPath, { readonly: true });
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='ThreadSearch'").get().sql;
    const rows = db.prepare('SELECT rowid, content_id, subject, to_, from_, categories, body FROM ThreadSearch ORDER BY rowid').all();
    db.close();
    return { schema, rows };
  };
  const before = snapshot();
  // An unknown tokenizer makes CREATE VIRTUAL TABLE throw *after* the DROP, inside
  // the transaction — the strongest test that the DROP is rolled back too.
  assert.throws(() => reindex(dbPath, { tokenizer: 'no_such_tokenizer_xyz' }), /no such tokenizer/);
  const after = snapshot();
  assert.equal(after.schema, before.schema, 'original tokenizer/schema must be preserved');
  assert.deepEqual(after.rows, before.rows, 'original index rows must be untouched');
});

test('malformed Message.data JSON is tolerated (does not crash the rebuild)', () => {
  const dbPath = makeFixtureDb();
  const seed = new Database(dbPath);
  seed.prepare("INSERT INTO Message(id, threadId, data, date) VALUES('mX', 't:B', 'not valid json', 9)").run();
  seed.close();
  let stats;
  assert.doesNotThrow(() => { stats = reindex(dbPath); });
  assert.equal(stats.rows, 2);
  assert.equal(stats.messagesSeen, 5);
  const db = new Database(dbPath, { readonly: true });
  assert.deepEqual(matchIds(db, 'pineapple'), ['t:A']);
  db.close();
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test test/reindex.test.js`
Expected: FAIL — cannot find module `../src/reindex/reindex`.

- [ ] **Step 3: Write the implementation**

Create `src/reindex/reindex.js`:

```js
'use strict';
const Database = require('better-sqlite3');
const { buildThreadContent } = require('./build-content');

const FTS_TOKENIZER = 'porter unicode61 remove_diacritics 2';

function reindex(dbPath, options) {
  const tokenizer = (options && options.tokenizer) || FTS_TOKENIZER;
  const db = new Database(dbPath);
  try {
    db.pragma('busy_timeout = 5000');

    const threads = db.prepare('SELECT rowid, id, subject, data FROM Thread').all();
    const msgStmt = db.prepare('SELECT id, data FROM Message WHERE threadId = ? ORDER BY date ASC');
    const bodyStmt = db.prepare('SELECT value FROM MessageBody WHERE id = ?');

    const stats = { threads: threads.length, rows: 0, messagesSeen: 0, missingBodies: 0 };

    const rebuild = db.transaction(() => {
      db.exec('DROP TABLE IF EXISTS ThreadSearch');
      db.exec(
        `CREATE VIRTUAL TABLE ThreadSearch USING fts5(` +
        `tokenize = '${tokenizer}', content_id UNINDEXED, subject, to_, from_, categories, body)`
      );
      const ins = db.prepare(
        'INSERT INTO ThreadSearch(rowid, content_id, subject, to_, from_, categories, body) ' +
        'VALUES(@rowid, @content_id, @subject, @to_, @from_, @categories, @body)'
      );

      for (const t of threads) {
        const messages = msgStmt.all(t.id).map((r) => {
          stats.messagesSeen += 1;
          let data = {};
          try { data = JSON.parse(r.data); } catch (_) { data = {}; }
          const bodyRow = bodyStmt.get(r.id);
          if (!bodyRow) stats.missingBodies += 1;
          return { id: r.id, data, body: bodyRow ? bodyRow.value : null };
        });
        ins.run(buildThreadContent(t, messages));
        stats.rows += 1;
      }
    });

    rebuild();
    return stats;
  } finally {
    db.close();
  }
}

module.exports = { reindex, FTS_TOKENIZER };
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test test/reindex.test.js`
Expected: PASS (6 tests). The whole rebuild runs inside one transaction, so any failure rolls back and leaves the original index untouched.

- [ ] **Step 5: Commit**

```bash
git add src/reindex/reindex.js test/reindex.test.js
git commit -m "feat: reindex rebuilds ThreadSearch from full mail data, preserving rowid/content_id"
```

---

## Task 6: `verify` — post-rebuild safety gate

**Files:**
- Create: `src/reindex/verify.js`
- Test: `test/verify.test.js`

- [ ] **Step 1: Write the failing test**

Create `test/verify.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { reindex } = require('../src/reindex/reindex');
const { verify } = require('../src/reindex/verify');
const { makeFixtureDb } = require('./helpers/fixture-db');

test('verify passes on a rebuilt DB and runs golden queries', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const result = verify(dbPath, [
    { match: 'pineapple', expect: 't:A' },
    { match: 'facture2024', expect: 't:A' },
    { match: 'banana', expect: 't:B' },
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.integrity, 'ok');
  assert.equal(result.tsCount, 2);
  assert.equal(result.thCount, 2);
  assert.equal(result.linked, 2);
  assert.ok(result.goldenResults.every((g) => g.ok));
});

test('verify fails when a golden query does not hit its expected thread', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  const result = verify(dbPath, [{ match: 'pineapple', expect: 't:B' }]);
  assert.equal(result.ok, false);
});

test('verify never certifies an empty index (zero threads)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-empty-'));
  const dbPath = path.join(dir, 'edgehill.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE Thread (id TEXT PRIMARY KEY, subject TEXT, data TEXT);
    CREATE VIRTUAL TABLE ThreadSearch USING fts5(content_id UNINDEXED, subject, to_, from_, categories, body);
  `);
  db.close();
  const result = verify(dbPath, []);
  assert.equal(result.thCount, 0);
  assert.equal(result.tsCount, 0);
  assert.equal(result.ok, false); // 0 === 0 must NOT be treated as a pass
});

test('a malformed golden MATCH fails closed instead of throwing', () => {
  const dbPath = makeFixtureDb();
  reindex(dbPath);
  let result;
  // bare 'example.fr' is an FTS5 syntax error (the '.') — verify must not throw
  assert.doesNotThrow(() => { result = verify(dbPath, [{ match: 'example.fr', expect: 't:A' }]); });
  assert.equal(result.ok, false);
  assert.equal(result.goldenResults[0].ok, false);
  assert.ok(result.goldenResults[0].error, 'the FTS5 error message should be captured');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test test/verify.test.js`
Expected: FAIL — cannot find module `../src/reindex/verify`.

- [ ] **Step 3: Write the implementation**

Create `src/reindex/verify.js`:

```js
'use strict';
const Database = require('better-sqlite3');

function verify(dbPath, goldens) {
  const checks = goldens || [];
  const db = new Database(dbPath, { readonly: true });
  try {
    const integrity = db.pragma('integrity_check', { simple: true });
    const tsCount = db.prepare('SELECT COUNT(*) c FROM ThreadSearch').get().c;
    const thCount = db.prepare('SELECT COUNT(*) c FROM Thread').get().c;
    const linked = db.prepare(
      'SELECT COUNT(*) c FROM ThreadSearch ts JOIN Thread t ON t.rowid = ts.rowid AND t.id = ts.content_id'
    ).get().c;

    const goldenResults = checks.map((g) => {
      let hits = [];
      let error = null;
      try {
        // A malformed FTS5 MATCH (e.g. an unquoted term with '.') must fail the
        // golden closed, not throw and crash the whole verification.
        hits = db.prepare('SELECT content_id FROM ThreadSearch WHERE ThreadSearch MATCH ?')
          .all(g.match).map((r) => r.content_id);
      } catch (e) {
        error = e.message;
      }
      return { match: g.match, expect: g.expect, ok: error === null && hits.includes(g.expect), hits, error };
    });

    const ok =
      integrity === 'ok' &&
      thCount > 0 &&            // never certify an empty index (wiped/wrong DB)
      tsCount === thCount &&
      tsCount === linked &&
      goldenResults.every((g) => g.ok);

    return { ok, integrity, tsCount, thCount, linked, goldenResults };
  } finally {
    db.close();
  }
}

module.exports = { verify };
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test test/verify.test.js`
Expected: PASS (2 tests).

- [ ] **Step 5: Run the whole suite**

Run: `npm test`
Expected: PASS — all files green.

- [ ] **Step 6: Commit**

```bash
git add src/reindex/verify.js test/verify.test.js
git commit -m "feat: verify enforces integrity, row-preservation, and golden queries"
```

---

## Task 7: `scripts/reindex.js` — CLI entry

**Files:**
- Create: `scripts/reindex.js`
- Test: `test/cli-reindex.test.js`

- [ ] **Step 1: Write the failing test**

Create `test/cli-reindex.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const { makeFixtureDb } = require('./helpers/fixture-db');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'reindex.js');

test('CLI reindexes a given DB path and prints stats, exit 0', () => {
  const dbPath = makeFixtureDb();
  const out = execFileSync('node', [SCRIPT, dbPath], { encoding: 'utf8' });
  assert.match(out, /\[reindex\]/);
  assert.match(out, /"rows":2/);
  assert.match(out, /\[verify\].*"ok":true/s);
});

test('bare invocation refuses to touch the live DB (exit 2, no DB opened)', () => {
  // No path arg, no COURRIER_DB, no override → must refuse before opening any DB.
  const env = Object.assign({}, process.env, { COURRIER_DB: '', COURRIER_ALLOW_LIVE: '' });
  const r = spawnSync('node', [SCRIPT], { encoding: 'utf8', env });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Refusing to reindex the live Mailspring DB/);
  assert.doesNotMatch(r.stdout, /\[reindex\] \{/); // never got as far as running
});

test('an explicit COURRIER_DB path is allowed (safe-db.sh invocation path)', () => {
  const dbPath = makeFixtureDb();
  const env = Object.assign({}, process.env, { COURRIER_DB: dbPath, COURRIER_ALLOW_LIVE: '' });
  const out = execFileSync('node', [SCRIPT], { encoding: 'utf8', env });
  assert.match(out, /\[verify\].*"ok":true/s);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test test/cli-reindex.test.js`
Expected: FAIL — cannot find `scripts/reindex.js`.

- [ ] **Step 3: Write the implementation**

Create `scripts/reindex.js`:

```js
#!/usr/bin/env node
'use strict';
const path = require('node:path');
const os = require('node:os');
const { reindex } = require('../src/reindex/reindex');
const { verify } = require('../src/reindex/verify');

const DEFAULT_DB = path.join(
  os.homedir(), 'Library', 'Application Support', 'Mailspring', 'edgehill.db'
);
// An explicit path (argv or COURRIER_DB) is how safe-db.sh invokes this after it
// has quit Mailspring and taken a backup. A *bare* invocation falls back to the
// live DB with no backup and Mailspring possibly still writing — refuse that
// unless the caller explicitly opts in.
const explicitPath = process.argv[2] || process.env.COURRIER_DB;
const dbPath = explicitPath || DEFAULT_DB;

if (!explicitPath && process.env.COURRIER_ALLOW_LIVE !== '1') {
  console.error('[reindex] Refusing to reindex the live Mailspring DB directly (no backup, Mailspring may be running).');
  console.error('[reindex] Run it safely:   ./scripts/safe-db.sh reindex   (quits Mailspring + backs up first)');
  console.error('[reindex] Or pass an explicit DB path, or set COURRIER_ALLOW_LIVE=1 to override.');
  process.exit(2);
}

try {
  const stats = reindex(dbPath);
  console.log('[reindex]', JSON.stringify(stats));

  const result = verify(dbPath, []);
  console.log('[verify]', JSON.stringify({
    ok: result.ok, integrity: result.integrity,
    tsCount: result.tsCount, thCount: result.thCount, linked: result.linked,
  }));

  if (!result.ok) {
    console.error('[reindex] VERIFICATION FAILED');
    process.exit(1);
  }
} catch (e) {
  // Structured failure so safe-db.sh's captured output is diagnosable
  // (e.g. SQLITE_BUSY when Mailspring still holds the DB, missing file, etc.).
  console.error('[reindex] ERROR:', e && e.message ? e.message : e);
  process.exit(1);
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test test/cli-reindex.test.js`
Expected: PASS (1 test).

- [ ] **Step 5: Commit**

```bash
git add scripts/reindex.js test/cli-reindex.test.js
git commit -m "feat: reindex CLI runs reindex+verify on a DB path"
```

---

## Task 8: `scripts/safe-db.sh` — quit / backup / reindex / verify / rollback / relaunch

**Files:**
- Create: `scripts/safe-db.sh`
- Test: `test/safe-db.test.js`

- [ ] **Step 1: Write the failing test**

Create `test/safe-db.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeFixtureDb } = require('./helpers/fixture-db');

const repo = path.join(__dirname, '..');
const script = path.join(repo, 'scripts', 'safe-db.sh');
// COURRIER_SKIP_QUIT/NO_RELAUNCH keep the test from touching a real Mailspring.
const base = { COURRIER_SKIP_QUIT: '1', COURRIER_NO_RELAUNCH: '1' };

function runEnv(extra) {
  return Object.assign({}, process.env, base, extra);
}
function freshBackupDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-bk-'));
}
function matchCount(dbPath, term) {
  const db = new Database(dbPath, { readonly: true });
  const n = db.prepare('SELECT content_id FROM ThreadSearch WHERE ThreadSearch MATCH ?').all(term).length;
  db.close();
  return n;
}

test('safe-db.sh reindex backs up then rebuilds the index', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir();
  const out = execFileSync('bash', [script, 'reindex'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.match(out, /Backed up/);
  assert.match(out, /Reindex OK/);
  assert.equal(matchCount(dbPath, 'pineapple'), 1); // deep keyword now findable
  const backups = fs.readdirSync(backupDir).filter((f) => f.startsWith('edgehill.db-'));
  assert.ok(backups.length >= 1);
});

test('rollback with no backups reports it and exits 1 (not a silent death)', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir(); // empty
  const r = spawnSync('bash', [script, 'rollback'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /No backup to restore/);
});

test('reindex then rollback restores the pre-reindex DB', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir();
  const env = runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir });
  assert.equal(matchCount(dbPath, 'pineapple'), 0);           // before: not findable
  execFileSync('bash', [script, 'reindex'], { encoding: 'utf8', env });
  assert.equal(matchCount(dbPath, 'pineapple'), 1);           // after reindex: findable
  execFileSync('bash', [script, 'rollback'], { encoding: 'utf8', env });
  assert.equal(matchCount(dbPath, 'pineapple'), 0);           // after rollback: back to original
});

test('a failing reindex restores the backup and exits non-zero', () => {
  const dbPath = makeFixtureDb();
  const backupDir = freshBackupDir();
  const seed = new Database(dbPath);
  seed.exec('DROP TABLE Thread');   // makes reindex throw "no such table: Thread"
  seed.close();
  const r = spawnSync('bash', [script, 'reindex'],
    { encoding: 'utf8', env: runEnv({ COURRIER_DB: dbPath, COURRIER_BACKUP_DIR: backupDir }) });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /Reindex FAILED/);
  assert.match(r.stdout + r.stderr, /Restored/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test test/safe-db.test.js`
Expected: FAIL — `scripts/safe-db.sh` does not exist.

- [ ] **Step 3: Write the implementation**

Create `scripts/safe-db.sh`:

```bash
#!/usr/bin/env bash
# Safe envelope around the search reindex. Never writes the live DB while Mailspring runs.
# Usage: ./scripts/safe-db.sh reindex | rollback
set -euo pipefail

CMD="${1:-reindex}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DB="${COURRIER_DB:-$HOME/Library/Application Support/Mailspring/edgehill.db}"
DB_DIR="$(cd "$(dirname "$DB")" && pwd)"
DB_BASE="$(basename "$DB")"
BACKUP_DIR="${COURRIER_BACKUP_DIR:-$REPO_DIR/.backups}"
mkdir -p "$BACKUP_DIR"

relaunch() {
  [ "${COURRIER_NO_RELAUNCH:-}" = "1" ] || open -a Mailspring 2>/dev/null || true
}

quit_mailspring() {
  [ "${COURRIER_SKIP_QUIT:-}" = "1" ] && return 0
  pkill -x Mailspring 2>/dev/null || true
  pkill -x mailsync 2>/dev/null || true
  # Bounded wait: verify the native writer actually released the DB before we
  # snapshot/rewrite it. A torn backup or a reindex racing a live writer is worse
  # than a skipped run, so abort (leaving Mailspring up) rather than proceed.
  local i
  for i in $(seq 1 20); do
    if ! pgrep -x mailsync >/dev/null 2>&1 && ! pgrep -x Mailspring >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done
  echo "ABORT: Mailspring/mailsync still running after 10s — refusing to touch the DB." >&2
  exit 1
}

backup() {
  sqlite3 "$DB" "PRAGMA wal_checkpoint(TRUNCATE);" >/dev/null 2>&1 || true
  local ts dest
  ts="$(date +%Y%m%d-%H%M%S)"
  dest="$BACKUP_DIR/${DB_BASE}-${ts}.tar.gz"
  ( cd "$DB_DIR" && tar -czf "$dest" "$DB_BASE" ${DB_BASE}-wal ${DB_BASE}-shm 2>/dev/null ) \
    || ( cd "$DB_DIR" && tar -czf "$dest" "$DB_BASE" )
  if [ ! -f "$dest" ]; then
    echo "backup failed: $dest was not created" >&2
    return 1
  fi
  # Keep the 3 most recent backups. '|| true' so a zero-match glob under
  # 'set -o pipefail' can't kill the script.
  ls -1t "$BACKUP_DIR/${DB_BASE}-"*.tar.gz 2>/dev/null | tail -n +4 | xargs -r rm -f || true
  echo "$dest"
}

restore_latest() {
  local latest
  # '|| true' so a zero-match glob under pipefail doesn't abort before the guard
  # below (which is the whole point of a "no backup" message).
  latest="$(ls -1t "$BACKUP_DIR/${DB_BASE}-"*.tar.gz 2>/dev/null | head -1 || true)"
  if [ -z "$latest" ]; then
    echo "No backup to restore"
    return 1
  fi
  ( cd "$DB_DIR" && tar -xzf "$latest" )
  echo "Restored $latest"
}

case "$CMD" in
  reindex)
    quit_mailspring
    if ! dest="$(backup)"; then
      echo "Backup failed — not reindexing." >&2
      relaunch
      exit 1
    fi
    echo "Backed up -> $dest"
    if node "$REPO_DIR/scripts/reindex.js" "$DB"; then
      echo "Reindex OK"
    else
      echo "Reindex FAILED — restoring backup"
      restore_latest || echo "WARNING: restore also failed" >&2
      relaunch
      exit 1
    fi
    relaunch
    ;;
  rollback)
    quit_mailspring
    if restore_latest; then
      relaunch
    else
      relaunch
      exit 1
    fi
    ;;
  *)
    echo "usage: $0 {reindex|rollback}"
    exit 2
    ;;
esac
```

- [ ] **Step 4: Make it executable**

Run: `chmod +x scripts/safe-db.sh`
Expected: no output; `test -x scripts/safe-db.sh` succeeds.

- [ ] **Step 5: Run to verify it passes**

Run: `node --test test/safe-db.test.js`
Expected: PASS (1 test). A `.backups/` archive was created and `pineapple` is now findable.

- [ ] **Step 6: Ignore local backups**

Confirm `.backups/` is already in `.gitignore` (it is). If not, add it.

- [ ] **Step 7: Commit**

```bash
git add scripts/safe-db.sh test/safe-db.test.js
git commit -m "feat: safe-db.sh wraps reindex with quit/backup/verify/rollback"
```

---

## Task 9: Nightly launchd daemon

**Files:**
- Create: `launchd/com.courrier.reindex.plist`
- Create: `scripts/enable-reindex.sh`
- Create: `scripts/disable-reindex.sh`
- Test: `test/reindex-plist.test.js`

- [ ] **Step 1: Write the failing test**

Create `test/reindex-plist.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const plist = path.join(repo, 'launchd', 'com.courrier.reindex.plist');
const enableScript = path.join(repo, 'scripts', 'enable-reindex.sh');

test('plist template exists, lints, and schedules safe-db.sh reindex nightly', () => {
  assert.ok(fs.existsSync(plist), 'plist missing');
  const out = execFileSync('plutil', ['-lint', plist], { encoding: 'utf8' });
  assert.match(out, /OK/);
  const body = fs.readFileSync(plist, 'utf8');
  assert.match(body, /com\.courrier\.reindex/);
  assert.match(body, /safe-db\.sh/);
  assert.match(body, /reindex/);
  assert.match(body, /StartCalendarInterval/);
});

test('plist does not run at load (enabling only schedules, never fires a live reindex)', () => {
  const body = fs.readFileSync(plist, 'utf8');
  assert.match(body, /<key>RunAtLoad<\/key>\s*<false\/>/);
});

test('plist sets a PATH so launchd can find node at 03:00', () => {
  const body = fs.readFileSync(plist, 'utf8');
  assert.match(body, /<key>EnvironmentVariables<\/key>/);
  assert.match(body, /<key>PATH<\/key>/);
});

test('enable --render produces a valid plist whose DECODED path is the real repo (handles & in the path)', () => {
  // Render is side-effect free — does NOT install/bootstrap. Verifies the plist
  // parses (the & in my_apps&tools must be XML-escaped) AND that the value launchd
  // would see is the true repo path.
  const outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-plist-')), 'rendered.plist');
  execFileSync('bash', [enableScript, '--render', outFile], { encoding: 'utf8' });
  const rendered = fs.readFileSync(outFile, 'utf8');
  assert.doesNotMatch(rendered, /__REPO_DIR__/);
  assert.doesNotMatch(rendered, /__NODE_BIN__/);
  const json = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', outFile], { encoding: 'utf8' }));
  assert.deepEqual(json.ProgramArguments, ['/bin/bash', `${repo}/scripts/safe-db.sh`, 'reindex']);
  assert.equal(json.RunAtLoad, false);
  assert.ok(json.EnvironmentVariables && typeof json.EnvironmentVariables.PATH === 'string');
  assert.match(json.EnvironmentVariables.PATH, /\/bin/);
  assert.equal(json.StandardOutPath, `${repo}/.backups/reindex.log`);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test test/reindex-plist.test.js`
Expected: FAIL — plist missing.

- [ ] **Step 3: Write the plist**

Create `launchd/com.courrier.reindex.plist` (replace `__REPO_DIR__` with the absolute repo path when installing — `enable-reindex.sh` does this automatically):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.courrier.reindex</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>__REPO_DIR__/scripts/safe-db.sh</string>
    <string>reindex</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <!-- launchd runs with a minimal PATH; __NODE_BIN__ (filled in at install time)
         makes `node` resolvable so safe-db.sh's reindex step actually runs. -->
    <key>PATH</key>
    <string>__NODE_BIN__:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key><integer>3</integer>
    <key>Minute</key><integer>0</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>__REPO_DIR__/.backups/reindex.log</string>
  <key>StandardErrorPath</key>
  <string>__REPO_DIR__/.backups/reindex.err.log</string>
  <key>RunAtLoad</key>
  <false/>
</dict>
</plist>
```

Note: `__REPO_DIR__`/`__NODE_BIN__` are placeholders. `enable-reindex.sh` substitutes them at install time (XML-escaping the repo path, which contains `&`).

- [ ] **Step 4: Run to verify it passes**

Run: `node --test test/reindex-plist.test.js`
Expected: PASS (1 test).

- [ ] **Step 5: Write enable/disable scripts**

Create `scripts/enable-reindex.sh`:

```bash
#!/usr/bin/env bash
# Install + load the nightly reindex launchd job for the current user.
# Usage:
#   ./scripts/enable-reindex.sh              install + bootstrap the job
#   ./scripts/enable-reindex.sh --render F   only render the plist to file F (no install)
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.courrier.reindex"
TEMPLATE="$REPO_DIR/launchd/$LABEL.plist"

NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "node not found on PATH — install Node / run 'npm install' first." >&2; exit 1; }
NODE_BIN="$(dirname "$NODE")"

# Render the template with a LITERAL string replace via node (already a dependency).
# Both sed and bash 5.2 parameter expansion treat '&' in the replacement as the
# matched text, which would corrupt this repo's path (my_apps&tools). node's
# split().join() has no such special-character behavior. The plist is XML, so the
# path (containing &) is also XML-escaped.
render() {
  node -e '
    const fs = require("fs");
    const [tpl, repo, nodebin] = process.argv.slice(1);
    const xml = (x) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    let s = fs.readFileSync(tpl, "utf8");
    s = s.split("__REPO_DIR__").join(xml(repo));
    s = s.split("__NODE_BIN__").join(xml(nodebin));
    process.stdout.write(s);
  ' "$TEMPLATE" "$REPO_DIR" "$NODE_BIN"
}

if [ "${1:-}" = "--render" ]; then
  [ -n "${2:-}" ] || { echo "usage: $0 --render <outfile>" >&2; exit 2; }
  render > "$2"
  echo "Rendered -> $2"
  exit 0
fi

mkdir -p "$REPO_DIR/.backups"           # so launchd can open the log files
mkdir -p "$HOME/Library/LaunchAgents"
DEST="$HOME/Library/LaunchAgents/$LABEL.plist"
render > "$DEST"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$DEST"
echo "Loaded $LABEL (nightly 03:00). Logs: $REPO_DIR/.backups/reindex.log"
```

Create `scripts/disable-reindex.sh`:

```bash
#!/usr/bin/env bash
# Unload + remove the nightly reindex launchd job.
set -euo pipefail
LABEL="com.courrier.reindex"
DEST="$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$DEST"
echo "Unloaded and removed $LABEL"
```

- [ ] **Step 6: Make them executable**

Run: `chmod +x scripts/enable-reindex.sh scripts/disable-reindex.sh`
Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add launchd/com.courrier.reindex.plist scripts/enable-reindex.sh scripts/disable-reindex.sh test/reindex-plist.test.js
git commit -m "feat: nightly launchd daemon for safe reindex + enable/disable scripts"
```

---

## Task 10: Docs + live acceptance

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Add a "Search rebuild" section to `README.md`**

Append this section to `README.md`:

```markdown
## Search rebuild (Phase 1)

Mailspring's native search misses email because its index under-covers your mail
(missing/partial bodies, no attachment names). Courrier rebuilds the `ThreadSearch`
index in place from the full local data — every message in a thread, participant
email addresses, and attachment filenames — while Mailspring is closed.

```bash
npm install                 # once
npm test                    # run the unit + integration suite

./scripts/safe-db.sh reindex   # quit Mailspring, back up, rebuild, verify, relaunch
./scripts/safe-db.sh rollback  # restore the most recent pre-reindex backup

./scripts/enable-reindex.sh    # run the rebuild nightly at 03:00
./scripts/disable-reindex.sh   # stop the nightly job
```

Backups live in `.backups/` (last 3 kept). The rebuild preserves the exact
`ThreadSearch` schema, `rowid`, and `content_id`, so the native search bar and
`mailsync` keep working. It changes only the indexed *content* and adds a
`remove_diacritics 2` tokenizer tidy-up.
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: document the search-rebuild workflow"
```

- [ ] **Step 3: Live acceptance (manual, one-time — run on the real mailbox)**

Do this only after all tests pass. It operates on the live DB via the safe envelope, which backs up first.

1. In Mailspring today, search for a keyword you know is in a **reply deep inside a long thread** and confirm it does **not** appear (baseline). Note the keyword.
2. Run: `./scripts/safe-db.sh reindex`
   Expected: `Backed up -> …`, `[reindex] {"threads":…}`, `[verify] …"ok":true`, `Reindex OK`, Mailspring relaunches.
3. In the relaunched Mailspring, search that same keyword → it now appears. Also try a sender's full email address and an attachment filename.
4. If anything looks wrong: `./scripts/safe-db.sh rollback` restores the pre-reindex DB.

- [ ] **Step 4: Final full-suite run**

Run: `npm test`
Expected: every test file PASS.

---

## Related plans (separate — not in this plan)

- **Phase 0 — Stabilize & rebrand:** disable Mailspring auto-update (single-file patch to `src/browser/autoupdate-manager.js`), retire the auto-reapply daemon, display-only "Courrier" rebrand via `Info.plist` `CFBundleName`/`CFBundleDisplayName` + chrome strings (keeping `productName`/data-dir/bundle-id to protect saved credentials). Spec §4.5, §4.6, §13.
- **Phase 2 — IMAP body backfill:** fetch the 476 emails that have no `MessageBody` row over IMAP using the account's own settings, insert bodies, reindex. Opt-in, user-approved before running. Spec §4.7.

Each will get its own `docs/superpowers/plans/` file with the same TDD structure.
```
