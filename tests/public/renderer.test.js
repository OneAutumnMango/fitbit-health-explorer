const { test } = require('node:test');
const assert = require('node:assert');
const { install, load, settle } = require('./fake-dom');
const UI = require('../../public/charts');

const IDS = ['tab-list', 'view', 'notice', 'main', 'days-select', 'refresh-btn', 'login-btn', 'logout-btn',
  'updated', 'status-dot', 'status-text', 'banners', 'tracker-text', 'backfill-text', 'export-btn', 'export-form',
  'export-message', 'export-dataset', 'export-format', 'export-from', 'export-to', 'settings-btn', 'settings-form',
  'theme-toggle', 'connect-form', 'info-modal', 'modal-close', 'modal-backdrop', 'settings-modal', 'settings-close',
  'settings-backdrop', 'connect-modal', 'connect-close', 'connect-backdrop', 'export-modal', 'export-close',
  'export-backdrop', 'modal-content', 'export-submit', 'announce',
  'backup-state', 'backup-now', 'backup-download', 'backup-message'];

// The shell showing one stub tab. `state` steers the next load and sync time.
async function shell(t, api = {}) {
  const doc = install(t, IDS);
  const $ = (id) => doc.getElementById(id);
  $('days-select').value = '30';
  for (const [modal, close] of [['info-modal', 'modal-close'], ['export-modal', 'export-close']]) {
    $(modal).hidden = true;
    $(close).className = 'modal-close';
    $(modal).append($(close));
  }
  $('settings-modal').hidden = true;
  $('connect-modal').hidden = true;
  const state = { fail: null, syncedAt: 1 };
  window.INFO_CONTENT = { stats: { x: { title: 'X', label: '', what: '' } } };
  window.healthAPI = {
    status: async () => ({ hasCredentials: true, connected: true, lastSyncAt: state.syncedAt, running: false }),
    getCachedInsights: async () => ({ success: false }),
    getInsights: async () => ({ success: true }),
    exportUrl: () => '/api/export?x',
    getBackups: async () => ({ success: true, enabled: true, newest: null, error: null, backups: [] }),
    ...api,
  };
  UI.registerTab('home', {
    async load() { if (state.fail) throw new Error(state.fail); return null; },
    render(root, _data, ctx) { root.append(UI.infoButton('X', 'x', ctx.openInfo)); },
  });
  t.mock.method(globalThis, 'setTimeout', () => 0); // no polling by itself
  load('renderer.js');
  await settle();
  // A new sync, noticed by the next poll.
  const poll = async () => { state.syncedAt++; await $('refresh-btn').click(); await settle(); };
  return { doc, $, state, poll };
}

test('closing a dialog after a redraw focuses the equivalent opener', async (t) => {
  const { doc, $, poll } = await shell(t);
  const opener = $('view').querySelector('button');
  opener.focus();
  await opener.click();
  await poll();
  assert.equal(opener.isConnected, false);
  await $('modal-close').click();
  assert.notEqual(doc.activeElement, opener);
  assert.equal(doc.activeElement, $('view').querySelector('button'));
});

test('a failed background refresh says so and keeps what is shown', async (t) => {
  const { $, state, poll } = await shell(t);
  t.mock.method(console, 'warn', () => {});
  state.fail = 'database busy';
  await poll();
  await poll();
  assert.ok($('view').querySelector('button'));
  assert.equal($('view').querySelectorAll('.stale').length, 1);
  assert.match($('view').textContent, /Could not update.*database busy/);
  state.fail = null;
  await poll();
  assert.doesNotMatch($('view').textContent, /Could not update/);
});

test('an export is requested once, shows an error and saves the file it got', async (t) => {
  let reply = { success: false, message: 'from is after to' };
  let calls = 0;
  let release;
  const { doc, $ } = await shell(t, { fetchExport: async () => { calls++; await new Promise((r) => { release = r; }); return reply; } });
  const links = [];
  const append = doc.body.append.bind(doc.body);
  doc.body.append = (...nodes) => { links.push(...nodes); append(...nodes); };
  t.mock.method(URL, 'createObjectURL', () => 'blob:x');
  const submit = async () => {
    const done = $('export-form').fire('submit');
    assert.equal($('export-submit').textContent, 'Preparing…');
    await $('export-form').fire('submit'); // ignored while one is in progress
    release();
    await done;
    assert.equal($('export-submit').textContent, 'Download');
  };
  await submit();
  assert.match($('export-message').textContent, /from is after to/);
  assert.equal(links.length, 0);
  reply = { success: true, blob: 'B', name: 'fitbit-daily.csv' };
  await submit();
  assert.equal($('export-message').textContent, '');
  assert.equal(links.length, 1);
  assert.equal(links[0].getAttribute('download'), 'fitbit-daily.csv');
  assert.equal(calls, 2);
});

test('only changes of state are announced, not the age of the data', async (t) => {
  const { $, poll } = await shell(t);
  assert.match($('updated').textContent, /^Updated /);
  assert.equal($('announce').textContent, '');
  await poll();
  assert.equal($('announce').textContent, 'Data updated');
  assert.doesNotMatch($('announce').textContent, /ago|just now/);
  const html = require('fs').readFileSync(require('path').join(__dirname, '../../public/index.html'), 'utf8');
  assert.doesNotMatch(html, /id="updated"[^>]*role=/);
  assert.match(html, /id="announce"[^>]*role="status"/);
});

test('closing the export dialog while it prepares aborts it and saves nothing', async (t) => {
  const pending = [];
  const { doc, $ } = await shell(t, {
    fetchExport: (_url, { signal }) => new Promise((resolve) => pending.push({ signal, resolve })),
  });
  const links = [];
  const append = doc.body.append.bind(doc.body);
  doc.body.append = (...nodes) => { links.push(...nodes); append(...nodes); };
  t.mock.method(URL, 'createObjectURL', () => 'blob:x');
  await $('export-btn').click();
  const first = $('export-form').fire('submit');
  await $('export-close').click();
  assert.equal(pending[0].signal.aborted, true);
  assert.equal($('export-submit').textContent, 'Download');
  await $('export-btn').click();
  const second = $('export-form').fire('submit'); // possible before the first has settled
  pending[0].resolve({ success: true, blob: 'B', name: 'old.csv' });
  await first;
  assert.equal(links.length, 0);
  assert.equal($('export-submit').textContent, 'Preparing…');
  pending[1].resolve({ success: true, blob: 'B', name: 'new.csv' });
  await second;
  assert.deepEqual(links.map((l) => l.getAttribute('download')), ['new.csv']);
});

const BACKUPS = { success: true, enabled: true, newest: null, error: null, backups: [] };

test('the export dialog shows the last backup and makes one', async (t) => {
  let reply = BACKUPS;
  let made = { success: false, message: 'There is no data to back up yet' };
  const { $ } = await shell(t, { getBackups: async () => reply, createBackup: async () => made });
  const open = async () => { await $('export-btn').click(); await settle(); };
  await open();
  assert.match($('backup-state').textContent, /No backup yet/);
  assert.equal($('backup-download').getAttribute('aria-disabled'), 'true');
  await $('backup-now').click();
  assert.match($('backup-message').textContent, /No backup made: There is no data/);
  reply = { ...BACKUPS, newest: new Date().toISOString(), backups: [{ file: 'x', size: 2500000 }] };
  made = { success: true, file: 'x' };
  await $('backup-now').click();
  assert.equal($('backup-message').textContent, '');
  assert.match($('backup-state').textContent, /Last backup .*2\.5 MB/);
  assert.equal($('backup-download').getAttribute('aria-disabled'), 'false');
  assert.equal($('backup-now').textContent, 'Back up now');
  reply = { ...reply, enabled: false, error: 'disk full' };
  await open();
  assert.match($('backup-state').textContent, /Nightly backups are off/);
  assert.match($('backup-message').textContent, /Backup failed: disk full/);
});

test('the latest backup is downloaded, and a failure shown', async (t) => {
  const urls = [];
  const { $ } = await shell(t, {
    getBackups: async () => ({ ...BACKUPS, newest: new Date().toISOString(), backups: [{ file: 'x', size: 9 }] }),
    fetchExport: async (url) => { urls.push(url); return { success: false, message: 'No such backup' }; },
  });
  await $('export-btn').click();
  await settle();
  await $('backup-download').click();
  assert.deepEqual(urls, ['/api/backup/download']);
  assert.match($('backup-message').textContent, /Download failed: No such backup/);
});

test('a failing backup is shown on the page, connected or not', async (t) => {
  for (const connected of [true, false]) {
    const { $ } = await shell(t, {
      status: async () => ({ hasCredentials: true, connected, lastSyncAt: 1, backupError: 'disk full' }),
    });
    assert.match($('banners').textContent, /Backup failed: disk full/);
  }
});

test('a backup warning is shown on the page and in the dialog, beside the newest size', async (t) => {
  const { $ } = await shell(t, {
    status: async () => ({ hasCredentials: true, connected: true, lastSyncAt: 1, backupWarning: 'much smaller' }),
    getBackups: async () => ({
      ...BACKUPS, newest: '2026-06-01T00:00:00.000Z', warning: 'much smaller',
      backups: [{ createdAt: '2027-01-01T00:00:00.000Z', size: 9000000 }, { createdAt: '2026-06-01T00:00:00.000Z', size: 2500000 }],
    }),
  });
  assert.match($('banners').textContent, /Backup warning: much smaller/);
  await $('export-btn').click();
  await settle();
  assert.match($('backup-state').textContent, /2\.5 MB/);
  assert.match($('backup-message').textContent, /Backup warning: much smaller/);
});
