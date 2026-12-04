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
  'date-input', 'date-latest',
  'backup-state', 'backup-now', 'backup-download', 'backup-message',
  'settings-message', 'settings-save', 'maxhr-hint', 'set-sex', 'set-waist', 'set-frequency', 'set-duration',
  'set-intensity', 'set-maxhr', 'set-sleep',
  ...[0, 1, 2, 3, 4, 5, 6].map((day) => `set-day-${day}`)];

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
  const settingsClose = $('settings-close');
  settingsClose.className = 'modal-close';
  $('settings-modal').append(settingsClose);
  $('settings-form').reset = () => {};
  $('connect-modal').hidden = true;
  const state = { fail: null, syncedAt: 1, loads: [], ctx: null, backfill: undefined };
  window.INFO_CONTENT = { stats: { x: { title: 'X', label: '', what: '' } } };
  window.healthAPI = {
    status: async () => ({ hasCredentials: true, connected: true, lastSyncAt: state.syncedAt, running: false, backfill: state.backfill }),
    getCachedInsights: async () => ({ success: false }),
    getInsights: async () => ({ success: true }),
    exportUrl: () => '/api/export?x',
    getBackups: async () => ({ success: true, enabled: true, newest: null, error: null, backups: [] }),
    ...api,
  };
  UI.registerTab('home', {
    async load(_api, ctx) { state.loads.push(ctx.date); state.ctx = ctx; if (state.fail) throw new Error(state.fail); return null; },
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

// Choose a date in the header, as its calendar does: the field has the focus.
async function choose({ $ }, value) {
  $('date-input').focus();
  $('date-input').value = value;
  await $('date-input').fire('change');
  await settle();
}
const tomorrow = () => new Date(Date.now() + 86400000).toLocaleDateString('en-CA');

test('the page has a labelled date field and a Latest button, without inline styles', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '../../public/index.html'), 'utf8');
  assert.match(html, /<input type="date" id="date-input" aria-label="Day shown"[^>]*>/);
  assert.match(html, /<button class="btn-ghost" type="button" id="date-latest"[^>]*disabled>Latest<\/button>/);
  assert.doesNotMatch(html, /style=/);
});

test('choosing a date reloads with it, and Latest clears it', async (t) => {
  const page = await shell(t);
  const { $, state } = page;
  assert.deepEqual(state.loads, [null]);
  assert.equal($('date-latest').disabled, true);
  assert.equal($('date-input').getAttribute('max'), new Date().toLocaleDateString('en-CA'));
  await choose(page, '2026-06-07');
  assert.deepEqual(state.loads, [null, '2026-06-07']);
  assert.equal($('date-latest').disabled, false);
  assert.equal($('date-input').value, '2026-06-07');
  await $('date-latest').click();
  await settle();
  assert.deepEqual(state.loads, [null, '2026-06-07', null]);
  assert.equal($('date-latest').disabled, true);
  assert.equal($('date-input').value, '');
  // A disabled button cannot keep the focus.
  assert.equal(page.doc.activeElement, $('date-input'));
});

test('a future, impossible or empty date is ignored and the field put back', async (t) => {
  const page = await shell(t);
  const { $, state } = page;
  await choose(page, '2026-06-07');
  for (const value of [tomorrow(), '2999-01-01', '0002-06-07', '2026-02-30', '']) {
    await choose(page, value);
    assert.equal($('date-input').value, '2026-06-07', value);
  }
  assert.deepEqual(state.loads, [null, '2026-06-07']);
});

test('today can be chosen, and choosing the shown date again loads nothing', async (t) => {
  const page = await shell(t);
  const today = new Date().toLocaleDateString('en-CA');
  await choose(page, today);
  await choose(page, today);
  assert.deepEqual(page.state.loads, [null, today]);
});

test('a half-typed date is committed on Enter or on leaving, not while typing', async (t) => {
  const { $, state } = await shell(t);
  const input = $('date-input');
  const type = async (value) => {
    input.focus();
    await input.fire('keydown', { key: '2' });
    input.value = value;
    await input.fire('change');
    await settle();
  };
  await type('2002-06-07');
  assert.deepEqual(state.loads, [null]);
  assert.equal(input.value, '2002-06-07');
  await input.fire('keydown', { key: 'Enter' });
  await settle();
  assert.deepEqual(state.loads, [null, '2002-06-07']);
  await type('2026-06-01');
  await input.fire('blur');
  await settle();
  assert.deepEqual(state.loads, [null, '2002-06-07', '2026-06-01']);
  // After pointing at the field again, a pick counts at once.
  await input.fire('keydown', { key: '2' });
  await input.fire('pointerdown');
  input.value = '2026-06-02';
  await input.fire('change');
  await settle();
  assert.equal(state.loads.at(-1), '2026-06-02');
});

test('a redraw keeps the date and leaves a half-typed one in the field', async (t) => {
  const page = await shell(t);
  const { $, state, poll } = page;
  await choose(page, '2026-06-07');
  await $('date-input').fire('keydown', { key: '2' });
  $('date-input').value = '0002-06-07';
  await poll();
  assert.equal(state.loads.at(-1), '2026-06-07');
  assert.equal($('date-input').value, '0002-06-07');
});

test('a tab can set the date; its context follows at once', async (t) => {
  const { $, state } = await shell(t);
  const { ctx } = state;
  const first = ctx.setDate('2026-06-07');
  assert.equal(ctx.date, '2026-06-07');
  await first;
  assert.equal($('date-input').value, '2026-06-07');
  await ctx.setDate(tomorrow());
  assert.equal(ctx.date, '2026-06-07');
  await ctx.setDate(null);
  assert.equal(ctx.date, null);
  assert.equal($('date-latest').disabled, true);
});

test('backfill reaching into the range before a past date redraws it', async (t) => {
  const page = await shell(t);
  const { state } = page;
  const poll = async () => { await page.$('refresh-btn').click(); await settle(); };
  state.backfill = { done: false, oldest: '2025-01-01' };
  await poll();
  await choose(page, '2024-06-30'); // 30 days back from here is not fetched yet
  const before = state.loads.length;
  state.backfill = { done: false, oldest: '2024-06-15' };
  await poll();
  assert.equal(state.loads.length, before + 1);
});

test('the score dialog asks for the shown date; settings does not', async (t) => {
  const asked = [];
  const page = await shell(t, {
    getCachedInsights: async (query) => { asked.push(query); return { success: true, data: null }; },
    getSettings: async () => ({}),
  });
  const { $ } = page;
  const info = async () => { await $('view').querySelector('button').click(); await settle(); };
  await info();
  await choose(page, '2026-06-07');
  await info();
  await $('settings-btn').click();
  await settle();
  assert.deepEqual(asked, [{ days: 1, date: null }, { days: 1, date: '2026-06-07' }, { days: 1, date: null }]);
});

test('the settings dialog groups its fields, with work days Monday first', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '../../public/index.html'), 'utf8');
  const form = /<form id="settings-form"[\s\S]*?<\/form>/.exec(html)[0];
  const ids = (text) => [...text.matchAll(/id="set-([\w-]+)"/g)].map((m) => m[1]);
  const groups = form.split(/<fieldset class="group">/).slice(1)
    .map((part) => [/<legend>([^<]+)<\/legend>/.exec(part)[1], ids(part)]);
  assert.deepEqual(groups, [
    ['About you', ['sex', 'waist', 'maxhr']],
    ['Activity', ['frequency', 'duration', 'intensity']],
    ['Sleep and schedule', ['sleep', ...[1, 2, 3, 4, 5, 6, 0].map((day) => `day-${day}`)]],
  ]);
  assert.equal([...form.matchAll(/<input id="set-day-\d" type="checkbox"/g)].length, 7);
  assert.match(html, /<p>Used by the scores and sleep timing\. Saving recalculates your history\.<\/p>/);
});

test('work day boxes show the setting and are saved as a sorted array', async (t) => {
  const patches = [];
  const { $ } = await shell(t, {
    getSettings: async () => ({ workDays: [6, 0, 2] }),
    saveSettings: async (patch) => { patches.push(patch); return {}; },
  });
  const boxes = [0, 1, 2, 3, 4, 5, 6].map((day) => $(`set-day-${day}`));
  await $('settings-btn').click();
  await settle();
  assert.deepEqual(boxes.map((box) => box.checked), [true, false, true, false, false, false, true]);
  boxes[0].checked = false;
  boxes[1].checked = true;
  await $('settings-form').fire('submit');
  assert.deepEqual(patches[0].workDays, [1, 2, 6]);
  await $('settings-btn').click();
  await settle();
  for (const box of boxes) box.checked = false;
  await $('settings-form').fire('submit');
  assert.deepEqual(patches[1].workDays, []);
});

const DEMO_HIDDEN = ['login-btn', 'logout-btn', 'refresh-btn', 'backup-now', 'backup-download'];

test('demo mode says the data is made up and hides what it cannot do', async (t) => {
  const { $ } = await shell(t, {
    status: async () => ({ demo: true, hasCredentials: true, connected: true, lastSyncAt: 1 }),
  });
  assert.match($('banners').textContent, /Demo mode: this is made-up data\./);
  for (const id of DEMO_HIDDEN) assert.equal($(id).hidden, true, id);
  assert.equal($('export-btn').hidden, false);
});

test('without demo mode there is no demo banner and the buttons show', async (t) => {
  const { $ } = await shell(t);
  assert.doesNotMatch($('banners').textContent, /Demo mode/);
  for (const id of ['logout-btn', 'refresh-btn', 'backup-now', 'backup-download']) assert.equal($(id).hidden, false, id);
});

test('only keys that edit the value hold back a pick', async (t) => {
  const { $, state } = await shell(t);
  const input = $('date-input');
  let day = 1;
  const pickAfter = async (event) => {
    await input.fire('pointerdown');
    input.focus();
    await input.fire('keydown', event);
    const value = `2026-06-${String(day++).padStart(2, '0')}`;
    input.value = value;
    await input.fire('change');
    await settle();
    return state.loads.at(-1) === value;
  };
  for (const event of [{ key: ' ' }, { key: 'Tab' }, { key: 'Escape' }, { key: 'Shift' },
    { key: 'ArrowDown', altKey: true }, { key: 'ArrowUp', ctrlKey: true }, { key: 'ArrowLeft', metaKey: true },
    { key: 'ArrowRight', shiftKey: true }]) {
    assert.equal(await pickAfter(event), true, JSON.stringify(event));
  }
  for (const key of ['0', '9', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'PageUp', 'PageDown', 'Home', 'End']) {
    assert.equal(await pickAfter({ key }), false, key);
  }
});

test('the latest pickable day is rewritten only when it changes', async (t) => {
  const { $, poll } = await shell(t);
  const input = $('date-input');
  const written = t.mock.method(input, 'setAttribute');
  await poll();
  assert.equal(written.mock.callCount(), 0);
  input.removeAttribute('max');
  await poll();
  assert.equal(written.mock.callCount(), 1);
});
