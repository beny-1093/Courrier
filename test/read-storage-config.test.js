'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readConfiguredCapBytes } = require('../src/reindex/read-storage-config');

function writeConfig(obj) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-config-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(obj));
  return file;
}

test('returns null when the config file does not exist', () => {
  assert.equal(readConfiguredCapBytes('/nonexistent/config.json'), null);
});

test('returns null when no courrier-storage.capMB is set', () => {
  const file = writeConfig({ '*': { accounts: [] } });
  assert.equal(readConfiguredCapBytes(file), null);
});

test('reads the cap (in MB) and converts it to bytes', () => {
  const file = writeConfig({ '*': { 'courrier-storage': { capMB: 2048 } } });
  assert.equal(readConfiguredCapBytes(file), 2048 * 1024 * 1024);
});

test('ignores a non-positive-number capMB (treated as unset)', () => {
  const file = writeConfig({ '*': { 'courrier-storage': { capMB: 0 } } });
  assert.equal(readConfiguredCapBytes(file), null);
  const file2 = writeConfig({ '*': { 'courrier-storage': { capMB: 'lots' } } });
  assert.equal(readConfiguredCapBytes(file2), null);
});

test('malformed JSON does not throw', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-config-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, 'not json');
  assert.doesNotThrow(() => readConfiguredCapBytes(file));
  assert.equal(readConfiguredCapBytes(file), null);
});
