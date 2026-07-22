'use strict';
let tab = null;

// Persisted as courrier-storage.capMB in Mailspring's config.json — the same
// key scripts/evict.js reads for the nightly run (read-storage-config.js).
const config = {
  capMB: {
    type: 'number',
    default: 4096,
    title: 'Local storage cap (MB)',
  },
};

function activate() {
  try {
    const { PreferencesUIStore } = require('mailspring-exports');
    tab = new PreferencesUIStore.TabItem({
      tabId: 'Storage',
      displayName: 'Storage',
      componentClassFn: () => require('./storage-tab').default,
      order: 129,
    });
    PreferencesUIStore.registerPreferencesTab(tab);
  } catch (e) {
    // A plugin fault must never crash Mailspring.
    console.error('[courrier-storage] failed to activate:', e && e.message ? e.message : e);
  }
}

function deactivate() {
  try {
    if (tab) {
      const { PreferencesUIStore } = require('mailspring-exports');
      // The store filters on tabId (or the item itself) — category-mapper's
      // `.sectionId` is undefined and silently unregisters nothing.
      PreferencesUIStore.unregisterPreferencesTab(tab.tabId);
    }
  } catch (e) { /* ignore */ }
  tab = null;
}

module.exports = { config, activate, deactivate };
