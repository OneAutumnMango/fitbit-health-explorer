const { test } = require('node:test');
const assert = require('node:assert');
const { install, load, settle } = require('./fake-dom');
const UI = require('../../public/charts');

const IDS = ['tab-list', 'view', 'notice', 'main', 'days-select', 'refresh-btn', 'login-btn', 'logout-btn',
  'updated', 'status-dot', 'status-text', 'banners', 'tracker-text', 'backfill-text', 'export-btn', 'export-form',
  'export-message', 'export-dataset', 'export-format', 'export-from', 'export-to', 'settings-btn', 'settings-form',
  'theme-toggle', 'connect-form', 'info-modal', 'modal-close', 'modal-backdrop', 'settings-modal', 'settings-close',
  'settings-backdrop', 'connect-modal', 'connect-close', 'connect-backdrop', 'export-modal', 'export-close',
  'export-backdrop', 'modal-content'];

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

test('an export the server refuses shows its message and downloads nothing', async (t) => {
  let reply = { success: false, message: 'from is after to' };
  const { doc, $ } = await shell(t, { checkExport: async () => reply });
  const links = [];
  const append = doc.body.append.bind(doc.body);
  doc.body.append = (...nodes) => { links.push(...nodes); append(...nodes); };
  await $('export-form').fire('submit');
  assert.match($('export-message').textContent, /from is after to/);
  assert.equal(links.length, 0);
  reply = { success: true };
  await $('export-form').fire('submit');
  assert.equal($('export-message').textContent, '');
  assert.equal(links.length, 1);
});
