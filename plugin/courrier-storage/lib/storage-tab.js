'use strict';
const fs = require('fs');
const path = require('path');
const { React, AccountStore, DatabaseStore } = require('mailspring-exports');
// AppEnv is a window global in Mailspring, not a mailspring-exports member.
const AppEnv = global.AppEnv || (typeof window !== 'undefined' ? window.AppEnv : undefined);
const { aggregateUsage, formatBytes } = require('./usage');
const { runEvictNow } = require('./evict-now');
const e = React.createElement;

const BODY_SQL =
  'SELECT m.accountId accountId, SUM(LENGTH(CAST(mb.value AS BLOB))) bytes ' +
  'FROM MessageBody mb JOIN Message m ON m.id = mb.id ' +
  'WHERE mb.value IS NOT NULL GROUP BY m.accountId';
const FILE_SQL = 'SELECT id, accountId FROM File';

function attachmentDirBytes(filesDir, fileId) {
  const lc = String(fileId || '').toLowerCase();
  if (lc.length < 4) return 0;
  const dir = path.join(filesDir, lc.slice(0, 2), lc.slice(2, 4), lc);
  let total = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith('.')) continue;
      try { total += fs.statSync(path.join(dir, name)).size; } catch (_) { /* skip */ }
    }
  } catch (_) { /* dir absent (evicted / never downloaded) */ }
  return total;
}

class StorageTab extends React.Component {
  constructor(props) {
    super(props);
    this.state = { usage: null, error: null, evictStarted: false, confirmingEvict: false };
  }

  componentDidMount() {
    this._mounted = true;
    this._load();
  }

  componentWillUnmount() {
    this._mounted = false;
  }

  async _load() {
    try {
      const filesDir = path.join(AppEnv.getConfigDirPath(), 'files');
      const bodyRows = await DatabaseStore._query(BODY_SQL, []);
      const fileRows = await DatabaseStore._query(FILE_SQL, []);
      const usage = aggregateUsage(bodyRows, fileRows, (id) => attachmentDirBytes(filesDir, id));
      if (this._mounted) this.setState({ usage, error: null });
    } catch (err) {
      if (this._mounted) this.setState({ error: err.message || String(err) });
    }
  }

  _accountLabel(accountId) {
    const acct = AccountStore.accountForId(accountId);
    return acct ? acct.emailAddress : accountId;
  }

  _onCapChange = (event) => {
    const capMB = parseInt(event.target.value, 10);
    if (Number.isFinite(capMB) && capMB > 0) {
      this.props.config.set('courrier-storage.capMB', capMB);
    }
  };

  // Inline two-step confirm — no Electron dialog APIs, which plugins cannot
  // reliably require (module resolution differs from Mailspring's own bundle).
  _onEvictNow = () => {
    this.setState({ confirmingEvict: true });
  };

  _onCancelEvict = () => {
    this.setState({ confirmingEvict: false });
  };

  _onConfirmEvict = () => {
    const r = runEvictNow();
    if (r.ok) {
      this.setState({ evictStarted: true, confirmingEvict: false }); // evict.sh quits the app moments later
    } else {
      this.setState({ confirmingEvict: false, error: r.error });
    }
  };

  _renderBar(label, used, total, color) {
    const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
    return e('div', { key: label, style: { marginBottom: 10 } },
      e('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 12 } },
        e('span', null, label),
        e('span', null, formatBytes(used))),
      e('div', { style: { background: 'rgba(0,0,0,0.08)', borderRadius: 3, height: 8 } },
        e('div', { style: { background: color, borderRadius: 3, height: 8, width: `${pct}%` } })));
  }

  render() {
    const { usage, error, evictStarted } = this.state;
    const capMB = this.props.config.get('courrier-storage.capMB') || 4096;
    const capBytes = capMB * 1024 * 1024;

    let body;
    if (error) {
      body = e('div', { className: 'courrier-storage-error' }, `Could not read usage: ${error}`);
    } else if (!usage) {
      body = e('div', null, 'Measuring…');
    } else {
      const accountBars = Object.keys(usage.byAccount).map((accountId) => {
        const a = usage.byAccount[accountId];
        return this._renderBar(this._accountLabel(accountId), a.totalBytes, usage.totalBytes, '#4a90d9');
      });
      body = e('div', null,
        e('h6', null, `Total: ${formatBytes(usage.totalBytes)} of ${formatBytes(capBytes)} cap`),
        this._renderBar('All accounts', usage.totalBytes, capBytes, usage.totalBytes > capBytes ? '#d0021b' : '#7ed321'),
        e('h6', null, 'Per inbox'),
        accountBars,
        e('h6', null, 'By kind'),
        this._renderBar('Attachments', usage.attachmentBytes, usage.totalBytes, '#f5a623'),
        this._renderBar('Bodies', usage.bodyBytes, usage.totalBytes, '#9013fe'));
    }

    return e('div', { className: 'container-storage', style: { padding: 20, maxWidth: 560 } },
      e('h4', null, 'Local storage'),
      body,
      e('div', { style: { marginTop: 16 } },
        e('label', { style: { marginRight: 8 } }, 'Storage cap (MB):'),
        e('input', {
          type: 'number', min: 100, step: 100, defaultValue: capMB,
          onBlur: this._onCapChange, style: { width: 90 },
        })),
      e('div', { style: { marginTop: 16 } },
        evictStarted
          ? e('div', null, 'Eviction started — Mailspring will quit, evict, and relaunch.')
          : this.state.confirmingEvict
            ? e('div', null,
                e('div', { style: { marginBottom: 8, fontWeight: 600 } },
                  'Evict oldest mail beyond the cap? Mailspring will quit, back up, evict, and relaunch.'),
                e('div', { className: 'btn btn-danger', onClick: this._onConfirmEvict, style: { marginRight: 8 } }, 'Yes, evict now'),
                e('div', { className: 'btn', onClick: this._onCancelEvict }, 'Cancel'))
            : e('div', { className: 'btn', onClick: this._onEvictNow }, 'Evict now')),
      e('div', { style: { marginTop: 12, fontSize: 11, opacity: 0.7 } },
        'Eviction deletes the oldest message bodies and attachments beyond the cap. ' +
        'Headers stay, search stays complete (text is cached first), and content ' +
        're-downloads from the server when you open an evicted email.'));
  }
}

module.exports = { default: StorageTab };
