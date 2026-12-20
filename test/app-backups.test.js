'use strict';
// The app-bundle side of the backup prune that 66e06da fixed for DB snapshots.
//
// upgrade.sh kept the 3 newest app backups with
//   ls -1t "$BACKUP_DIR"/Mailspring.app-*.tar.gz | tail -n +4 | xargs -r rm -f
// which had two defects. The dangerous one is the glob: it also matches
// Mailspring.app-<ver>-prebrand-<ts>.tar.gz, the only local un-branding restore
// point (166 MB, made by hand, documented in README). One such file existed, so
// keep-3 spared it — but three more upgrade.sh runs would have deleted it. The
// second is the `xargs` whitespace splitting from 66e06da, latent here only
// because $REPO/.backups has no space today.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const lib = path.join(repo, 'scripts', 'lib', 'app-backups.sh');
const rollback = path.join(repo, 'scripts', 'rollback.sh');

const PREBRAND = 'Mailspring.app-1.19.1-prebrand-20260726-144325.tar.gz';
const PRE_VANILLA = 'Mailspring.app-pre-vanilla-20260726-144325.tar.gz';

// A BACKUP_DIR with a space in it. The runtime mirror launchd executes lives
// under "~/Library/Application Support/Courrier", which is what broke the DB
// prune for five months; this repo is also synced across devices through the
// my_apps&tools workspace, so a spaced clone path is one `git clone` away.
function spacedBackupDir() {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courrier-app-bk-')),
    'Application Support', 'Courrier', '.backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function seed(dir, names) {
  for (const n of names) fs.writeFileSync(path.join(dir, n), 'stub');
}

function remaining(dir) {
  return fs.readdirSync(dir).sort();
}

// One upgrade.sh-style prune: the shared function, nothing else. upgrade.sh
// itself downloads a release and writes /Applications, so the prune is driven
// through the library it sources.
function prune(dir, extraEnv) {
  return execFileSync('bash', ['-c',
    'set -euo pipefail; BACKUP_DIR="$1"; source "$2"; prune_app_backups',
    '_', dir, lib],
  { encoding: 'utf8', env: Object.assign({}, process.env, extraEnv || {}) });
}

test('only the <version>-<timestamp> names upgrade.sh writes are prunable', () => {
  const cases = [
    ['Mailspring.app-1.19.1-20260726-144325.tar.gz', true],
    ['Mailspring.app-unknown-20260726-144325.tar.gz', true],   // asar unreadable
    [PREBRAND, false],
    [PRE_VANILLA, false],
    ['Mailspring.app-handmade.tar.gz', false],
  ];
  for (const [name, prunable] of cases) {
    const r = spawnSync('bash', ['-c',
      'source "$1"; is_prunable_app_backup "$2"', '_', lib, name], { encoding: 'utf8' });
    assert.equal(r.status === 0, prunable,
      `${name} should be ${prunable ? 'prunable' : 'protected'} (exit ${r.status})`);
  }
});

test('the prebrand restore point survives any number of upgrade.sh prunes', () => {
  const dir = spacedBackupDir();
  seed(dir, [PREBRAND]);
  for (let i = 1; i <= 6; i++) {
    seed(dir, [`Mailspring.app-1.19.${i}-2026080${i}-120000.tar.gz`]);
    prune(dir);
    assert.ok(fs.existsSync(path.join(dir, PREBRAND)),
      `prebrand tarball deleted on prune #${i}`);
  }
  const left = remaining(dir);
  assert.equal(left.length, 4, `expected prebrand + 3 snapshots, got: ${left.join(', ')}`);
  assert.deepEqual(left.filter((n) => n !== PREBRAND), [
    'Mailspring.app-1.19.4-20260804-120000.tar.gz',
    'Mailspring.app-1.19.5-20260805-120000.tar.gz',
    'Mailspring.app-1.19.6-20260806-120000.tar.gz',
  ]);
});

test('prunes to the 3 newest even when BACKUP_DIR contains a space', () => {
  const dir = spacedBackupDir();
  assert.ok(dir.includes(' '), 'fixture must exercise the space');
  const all = ['20260101-000001', '20260102-000002', '20260103-000003',
    '20260104-000004', '20260105-000005', '20260106-000006']
    .map((ts) => `Mailspring.app-1.19.1-${ts}.tar.gz`);
  seed(dir, all);
  prune(dir);
  const left = remaining(dir);
  assert.equal(left.length, 3, `expected 3 snapshots, found ${left.length}: ${left.join(', ')}`);
  assert.deepEqual(left, all.slice(3));
});

test('prune keeps the newest by timestamp, not by version string', () => {
  const dir = spacedBackupDir();
  // A downgrade: 1.9.0 was installed last and so is the newest backup, but it
  // sorts below 1.20.x lexically. An app tarball is
  // Mailspring.app-<version>-<timestamp>, so a reverse-lexical sort of the
  // whole name — which is all the DB lister needs — would order by version and
  // delete the newest snapshot here.
  seed(dir, [
    'Mailspring.app-1.20.1-20260101-000000.tar.gz',
    'Mailspring.app-1.20.2-20260102-000000.tar.gz',
    'Mailspring.app-1.20.3-20260103-000000.tar.gz',
    'Mailspring.app-1.9.0-20260104-000000.tar.gz',
  ]);
  prune(dir);
  assert.deepEqual(remaining(dir), [
    'Mailspring.app-1.20.2-20260102-000000.tar.gz',
    'Mailspring.app-1.20.3-20260103-000000.tar.gz',
    'Mailspring.app-1.9.0-20260104-000000.tar.gz',
  ]);
});

test('protected tarballs do not consume the keep-N window', () => {
  const dir = spacedBackupDir();
  // Three protected files plus two real snapshots: counting the protected ones
  // would push both snapshots out of a keep-3 window.
  seed(dir, [PREBRAND, PRE_VANILLA, 'Mailspring.app-handmade.tar.gz',
    'Mailspring.app-1.19.1-20260801-120000.tar.gz',
    'Mailspring.app-1.19.2-20260802-120000.tar.gz']);
  prune(dir);
  assert.equal(remaining(dir).length, 5, 'nothing should have been pruned');
});

test('COURRIER_BACKUP_KEEP caps app backups as it does DB snapshots', () => {
  const dir = spacedBackupDir();
  const all = ['20260101-000001', '20260102-000002', '20260103-000003']
    .map((ts) => `Mailspring.app-1.19.1-${ts}.tar.gz`);
  seed(dir, all);
  prune(dir, { COURRIER_BACKUP_KEEP: '1' });
  assert.deepEqual(remaining(dir), [all[2]]);
});

test('rollback.sh --list still shows the prebrand restore point', () => {
  const dir = spacedBackupDir();
  seed(dir, [PREBRAND, 'Mailspring.app-1.19.1-20260801-120000.tar.gz']);
  const out = execFileSync('bash', [rollback, '--list'], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { COURRIER_APP_BACKUP_DIR: dir }),
  });
  assert.ok(out.includes(PREBRAND), `--list omitted the prebrand tarball:\n${out}`);
});

test('rollback.sh --backup still accepts the prebrand tarball by basename', () => {
  const dir = spacedBackupDir();
  seed(dir, [PREBRAND]);
  // COURRIER_ROLLBACK_DRY_RUN stops after resolving the target, so the test
  // exercises the lookup without quitting Mailspring or writing /Applications.
  const out = execFileSync('bash', [rollback, '--backup', PREBRAND], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, {
      COURRIER_APP_BACKUP_DIR: dir, COURRIER_ROLLBACK_DRY_RUN: '1',
    }),
  });
  assert.match(out, /DRY RUN/);
  assert.ok(out.includes(path.join(dir, PREBRAND)), `resolved path missing from:\n${out}`);
});
