// renderer.js — the app shell: header state, tabs, dialogs, theme and polling.
// Each tab lives in tabs/<id>.js and registers itself with UI.registerTab.
(() => {
  const { h } = UI;
  const $ = (id) => document.getElementById(id);
  const api = window.healthAPI;

  // Log uncaught errors to the browser console.
  window.addEventListener('error', (e) => console.error('[renderer error]', e.message));
  window.addEventListener('unhandledrejection', (e) => console.error('[renderer rejection]', e.reason?.message || e.reason));

  const daysSelect = $('days-select'), refreshBtn = $('refresh-btn');
  const dateInput = $('date-input'), latestBtn = $('date-latest');
  const loginBtn = $('login-btn'), logoutBtn = $('logout-btn');
  const view = $('view');

  let status = null;        // last /api/status reply
  let date = null;          // the day shown; null follows the latest
  let tab = UI.tabFromHash(location.hash);
  let jump = UI.sectionFromHash(location.hash); // a section to scroll to once drawn
  let shown = null;         // what is on screen (tab, range, data version); null forces a redraw
  let viewRequest = 0;      // only the newest load may render
  let syncing = false;      // a "Refresh now" click is in flight
  let refreshFailed = null; // its error message
  let pollTimer = null;

  // ---------- tabs ----------
  $('tab-list').replaceChildren(...UI.TABS.map(({ id, label }) => (
    h('li', {}, [h('a', { href: '#' + id, id: 'tab-' + id, text: label })]))));

  function markTab() {
    for (const { id, label } of UI.TABS) {
      if (id !== tab) { $('tab-' + id).removeAttribute('aria-current'); continue; }
      $('tab-' + id).setAttribute('aria-current', 'page');
      document.title = `${label} · Fitbit Health Explorer`;
    }
  }

  // `date` is read live, so that a tab sees a change before it is drawn again.
  const context = () => ({
    days: daysSelect.value, get date() { return date; }, setDate, api, openInfo, openSettings, redraw,
  });

  // Draw the current tab again, after its own state changed.
  function redraw() {
    shown = null;
    return showView();
  }

  // ---------- the day shown ----------
  function syncDate() {
    dateInput.value = date || '';
    latestBtn.disabled = !date;
  }
  // null follows the latest. A future or invalid date changes nothing.
  function setDate(next) {
    if (next !== null && !UI.pickableDate(next)) return Promise.resolve();
    const changed = next !== date;
    date = next;
    syncDate();
    return changed ? showView() : Promise.resolve();
  }
  // The field's value, put back if it cannot be shown.
  function commitDate() {
    typing = false;
    if (!UI.pickableDate(dateInput.value)) syncDate();
    else setDate(dateInput.value);
  }
  // A pick from the calendar counts at once; typing waits for Enter or leaving
  // the field, so that a date is not cut short.
  let typing = false;
  // Keys that change the value. Others, such as the one opening the calendar, do not.
  const editsValue = (e) => /^([0-9]|Backspace|Delete|PageUp|PageDown|Home|End)$/.test(e.key)
    || (e.key.startsWith('Arrow') && !(e.altKey || e.ctrlKey || e.metaKey || e.shiftKey));
  dateInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commitDate();
    else if (editsValue(e)) typing = true;
  });
  dateInput.addEventListener('pointerdown', () => { typing = false; });
  dateInput.addEventListener('change', () => { if (!typing || document.activeElement !== dateInput) commitDate(); });
  dateInput.addEventListener('blur', () => {
    if (dateInput.value !== (date || '')) commitDate();
    typing = false;
  });
  latestBtn.addEventListener('click', () => {
    dateInput.focus(); // the button is about to be disabled
    setDate(null);
  });

  // Scroll to the section the address names, once it is there.
  function jumpToSection() {
    const target = jump && $(`${tab}-${jump}`);
    if (!target) return;
    // A tab with sub-tabs shows the section first.
    const anchor = UI.getTab(tab)?.reveal?.(jump);
    jump = null;
    if (anchor) anchor.scrollIntoView({ block: 'nearest' });
    else target.scrollIntoView();
    target.focus({ preventScroll: true });
  }
  const title = () => h('h2', { class: 'page-title', text: UI.TABS.find((t) => t.id === tab).label });

  // The data version: a new sync, or backfill that matters to the range shown.
  const viewKey = () => [tab, daysSelect.value, date, status?.connected, status?.lastSyncAt,
    UI.backfillMark(status?.backfill, daysSelect.value, date || undefined)].join('|');

  // What the user has opened, scrolled or focused in the view, to put back after
  // a redraw of the same tab.
  const FOCUSABLE = 'a[href], button, input, select, summary, [tabindex]';
  const nameOf = (el) => el.id || [el.tagName, el.getAttribute('aria-label') || el.textContent].join(':');
  const named = (name) => [...view.querySelectorAll(FOCUSABLE)].filter((el) => nameOf(el) === name);
  function viewState() {
    const el = view.contains(document.activeElement) ? document.activeElement : null;
    return {
      open: [...view.querySelectorAll('details[open]')].map((d) => d.dataset.key),
      scrolls: [...view.querySelectorAll('.table-wrap')].map((w) => [w.getAttribute('aria-label'), w.scrollLeft, w.scrollTop]),
      focus: el && { name: nameOf(el), index: named(nameOf(el)).indexOf(el) },
    };
  }
  function restore({ open, scrolls, focus }) {
    for (const details of view.querySelectorAll('details')) {
      if (!open.includes(details.dataset.key)) continue;
      details.fill?.();
      details.open = true;
    }
    for (const [label, left, top] of scrolls) {
      const wrap = [...view.querySelectorAll('.table-wrap')].find((w) => w.getAttribute('aria-label') === label);
      wrap?.scrollTo(left, top);
    }
    if (focus) named(focus.name)[focus.index]?.focus({ preventScroll: true });
  }

  // Load and draw the current tab if what it shows is out of date. Never calls Google.
  async function showView() {
    const definition = UI.getTab(tab);
    const visible = !!status && (status.connected || !!definition?.offline);
    view.hidden = !visible;
    $('notice').hidden = !status || visible;
    if (!visible) { shown = null; viewRequest++; return; }
    const key = viewKey();
    if (key === shown) { jumpToSection(); return; }
    shown = key;
    const request = ++viewRequest;

    if (view.dataset.tab !== tab) {
      view.dataset.tab = tab;
      view.dataset.drawn = '';
      view.replaceChildren(title(), h('p', { class: 'loading', role: 'status', text: 'Loading…' }));
    }
    // What the tab shows: its own state counts too.
    const range = [tab, daysSelect.value, date, definition.key?.() ?? ''].join('|');
    try {
      const data = definition.load ? await definition.load(api, context()) : null;
      if (request !== viewRequest) return;
      const root = h('div');
      definition.render(root, data, context()); // charts draw once on the page
      const before = view.dataset.drawn ? viewState() : null;
      // Charts draw a frame later; hold the height so the scroll position stays.
      view.style.minHeight = `${view.offsetHeight}px`;
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => { view.style.minHeight = ''; })));
      view.replaceChildren(title(), root);
      view.dataset.drawn = range;
      if (before) restore(before);
      jumpToSection();
    } catch (e) {
      if (request !== viewRequest) return;
      shown = null; // try again at the next poll
      console.warn(`[tab ${tab}] ${e.message}`);
      if (view.dataset.drawn === range) { // keep what is on screen, and say so
        view.querySelector('.stale')?.remove();
        view.children[0].after(h('p', { class: 'banner stale', role: 'status', text: `Could not update: ${e.message}` }));
        return;
      }
      const before = view.dataset.drawn ? viewState() : null;
      // Not a range, so the next successful draw keeps the focus too.
      view.dataset.drawn = 'failed';
      const controls = definition.fallback?.(context());
      view.replaceChildren(title(), ...(controls ? [controls] : []),
        UI.emptyState('Could not load this section', e.message, { big: true, icon: '⚠' }));
      if (before) restore(before);
    }
  }

  window.addEventListener('hashchange', () => {
    if (location.hash === '#main') return; // the skip link
    tab = UI.tabFromHash(location.hash);
    jump = UI.sectionFromHash(location.hash);
    markTab();
    if (!jump) window.scrollTo(0, 0);
    showView();
  });

  // A link to the section already in the address changes nothing by itself.
  document.addEventListener('click', (e) => {
    const href = e.target.closest?.('a')?.getAttribute('href');
    if (!href || href !== location.hash) return;
    jump = UI.sectionFromHash(href);
    jumpToSection();
  });

  // ---------- header and polling ----------
  // Screen readers hear changes of state, not the age of the data each minute.
  let announced; // the state last seen
  function announce(state, message) {
    if (state === announced) return;
    // Data that is already there when the page opens is not news.
    const quiet = announced === undefined && state.startsWith('updated');
    announced = state;
    setText('announce', quiet ? '' : message);
  }

  function setUpdating(on, text) {
    const el = $('updated');
    el.hidden = false;
    el.classList.toggle('refreshing', on);
    // Only rewritten on change, so the live region is not announced every poll.
    if (el.textContent === text) return;
    el.replaceChildren(...(on ? [h('span', { class: 'spin' })] : []), text);
  }

  function bannerMessages() {
    const messages = [];
    if (status.demo) messages.push('Demo mode: this is made-up data.');
    if (status.backupError) messages.push('Backup failed: ' + status.backupError);
    if (status.backupWarning) messages.push('Backup warning: ' + status.backupWarning);
    if (!status.hasCredentials) messages.push('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, then restart');
    if (status.needsReconnect) messages.push('Google connection expired. Reconnect.');
    if (status.connected && !status.needsReconnect) {
      const error = status.lastError || refreshFailed;
      if (error) messages.push('Update failed: ' + error);
      if (status.failed?.length) messages.push('Some data could not be updated: ' + status.failed.join(', '));
    }
    return messages;
  }

  // First sync still to come, or a run in progress.
  function isUpdating() {
    if (syncing || status.running) return true;
    return status.connected && !status.needsReconnect && !status.lastSyncAt && !status.lastError;
  }

  // Only written on change, so that live regions are not announced again.
  function setText(id, text) {
    if ($(id).textContent !== text) $(id).textContent = text;
  }
  function setMeta(id, text) {
    $(id).hidden = !text;
    setText(id, text || '');
  }

  function renderStatus() {
    const { connected, needsReconnect, lastSyncAt } = status;
    const live = connected && !needsReconnect;
    $('status-dot').className = 'status-dot' + (live ? ' connected' : '');
    setText('status-text', live ? 'Connected' : needsReconnect ? 'Reconnect needed' : 'Not connected');
    const today = UI.localToday(); // moves on at midnight
    if (dateInput.getAttribute('max') !== today) dateInput.setAttribute('max', today);
    const demo = !!status.demo; // nothing there to connect, sync or back up
    loginBtn.hidden = demo || live;
    logoutBtn.hidden = demo || !connected;
    for (const id of ['refresh-btn', 'backup-now', 'backup-download']) $(id).hidden = demo;
    refreshBtn.disabled = !live;
    // While busy the button stays focusable, so keyboard focus is not lost.
    refreshBtn.setAttribute('aria-disabled', String(isUpdating()));
    setText('refresh-btn', syncing ? 'Syncing…' : 'Refresh now');
    const messages = bannerMessages();
    const current = [...$('banners').children].map((el) => el.textContent);
    if (JSON.stringify(messages) !== JSON.stringify(current)) {
      $('banners').replaceChildren(...messages.map((text) => h('div', { class: 'banner', text })));
    }
    setMeta('tracker-text', connected && UI.trackerText(status.tracker));
    setMeta('backfill-text', connected && UI.backfillText(status.backfill));

    if (!connected) $('updated').hidden = true;
    else if (isUpdating()) {
      setUpdating(true, 'Updating…');
      announce('updating', 'Updating…');
    } else {
      setUpdating(false, 'Updated ' + UI.relativeTime(lastSyncAt));
      announce(`updated ${lastSyncAt}`, 'Data updated');
    }
  }

  // Read the server status, redraw after new data, and schedule the next read.
  async function poll() {
    clearTimeout(pollTimer);
    const next = await api.status();
    clearTimeout(pollTimer); // a concurrent poll may have scheduled one
    if (next.success === false) {
      setUpdating(false, 'Cannot reach the server');
      announce('unreachable', 'Cannot reach the server');
      pollTimer = setTimeout(poll, 5000);
      return;
    }
    status = next;
    const dialog = $('connect-modal');
    if (status.connected && !status.needsReconnect && !dialog.hidden) closeDialog(dialog);
    renderStatus();
    await showView();
    pollTimer = setTimeout(poll, isUpdating() || !dialog.hidden ? 5000 : 60000);
  }

  refreshBtn.addEventListener('click', async () => {
    if (isUpdating()) return;
    syncing = true;
    refreshFailed = null;
    renderStatus();
    const res = await api.getInsights({ days: daysSelect.value }); // sync, then read
    syncing = false;
    if (!res.success) refreshFailed = res.message;
    shown = null; // redraw even if the sync time is unchanged
    await poll();
  });

  daysSelect.addEventListener('change', showView);

  logoutBtn.addEventListener('click', async () => {
    await api.logout();
    await poll();
  });

  // ---------- dialogs ----------
  const openers = new Map(); // dialog -> what to focus again

  function openDialog(dialog) {
    if (dialog.hidden) {
      const el = document.activeElement;
      // A redraw replaces the view's elements, so remember which one it was.
      const name = view.contains(el) ? nameOf(el) : null;
      openers.set(dialog, { el, name, index: name && named(name).indexOf(el) });
    }
    dialog.hidden = false;
    dialog.querySelector('.modal-close').focus();
  }
  function closeDialog(dialog) {
    if (dialog.hidden) return;
    dialog.hidden = true;
    if (dialog.id === 'export-modal') cancelExport();
    const opener = openers.get(dialog);
    if (!opener) return;
    if (opener.el.isConnected) opener.el.focus();
    else if (opener.name) (named(opener.name)[opener.index] || $('main')).focus();
  }

  const dialogs = [
    ['info-modal', 'modal-close', 'modal-backdrop'],
    ['settings-modal', 'settings-close', 'settings-backdrop'],
    ['connect-modal', 'connect-close', 'connect-backdrop'],
    ['export-modal', 'export-close', 'export-backdrop'],
  ].map(([id, ...closers]) => {
    for (const closer of closers) $(closer).addEventListener('click', () => closeDialog($(id)));
    return $(id);
  });

  window.addEventListener('keydown', (e) => {
    const open = dialogs.find((d) => !d.hidden);
    if (!open) return;
    if (e.key === 'Escape') closeDialog(open);
    if (e.key !== 'Tab') return;
    // Keep keyboard focus inside the dialog.
    const items = [...open.querySelectorAll('a[href], button, input, select')].filter((el) => !el.disabled);
    const edge = e.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement === edge || !open.contains(document.activeElement)) {
      e.preventDefault();
      (e.shiftKey ? items.at(-1) : items[0]).focus();
    }
  });

  // The score details of the latest day (up to `asOf`) and the profile age, for
  // the dialogs.
  async function latestScores(asOf = null) {
    const res = await api.getCachedInsights({ days: 1, date: asOf });
    const data = res.success ? res.data : null;
    const age = Number(data?.dashboard?.profile.age);
    return { detail: data?.scores.today?.detail || {}, age: Number.isFinite(age) && age > 0 ? age : null };
  }

  // ---------- score explanations ----------
  // A short summary; the full entry is on the Info tab.
  async function openInfo(key) {
    const info = window.INFO_CONTENT.stats[key];
    if (!info) return;
    const today = h('div');
    const link = h('a', { href: `#info/${key}`, text: 'Formula, limits and sources on the Info page →' });
    link.addEventListener('click', () => closeDialog($('info-modal')));
    $('modal-content').replaceChildren(
      h('h2', { id: 'info-title', text: info.title }), h('div', { class: 'modal-range', text: info.label }),
      h('p', { text: info.what }), today, h('p', { class: 'modal-more' }, [link]),
    );
    openDialog($('info-modal'));
    const asOf = date;
    const rows = UI.inputRows(key, (await latestScores(asOf)).detail[key]);
    if (rows.length) {
      today.replaceChildren(h('h3', { text: `Inputs for the latest scored day${asOf ? ` up to ${UI.fmtDateYear(asOf)}` : ''}` }), h('ul', { class: 'breakdown' }, rows.map(([label, value]) => (
        h('li', {}, [h('span', { text: label }), h('span', { class: 'bk-val', text: value })])))));
    }
  }

  // ---------- export ----------
  $('export-btn').addEventListener('click', () => {
    $('export-message').textContent = '';
    openDialog($('export-modal'));
    $('backup-message').textContent = '';
    showBackups();
  });

  // Save a fetched file under its name.
  function saveFile({ blob, name }) {
    const href = URL.createObjectURL(blob);
    const link = h('a', { href, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60000);
  }

  let exporting = null; // aborts the download being prepared
  // Not `disabled`, so that keyboard focus stays on the button.
  function setExporting(request) {
    exporting = request;
    $('export-submit').setAttribute('aria-disabled', String(!!request));
    $('export-submit').textContent = request ? 'Preparing…' : 'Download';
  }
  function cancelExport() {
    if (!exporting) return;
    exporting.abort();
    setExporting(null);
  }

  $('export-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (exporting) return;
    const [dataset, format, from, to] = ['dataset', 'format', 'from', 'to'].map((name) => $('export-' + name).value);
    const reversed = from && to && from > to;
    $('export-message').textContent = reversed ? 'The start date is after the end date.' : '';
    if (reversed) return;
    const request = new AbortController();
    setExporting(request);
    const res = await api.fetchExport(api.exportUrl({ dataset, format, from, to }), { signal: request.signal });
    if (request.signal.aborted) return; // the dialog was closed
    setExporting(null);
    if (!res.success) { $('export-message').textContent = `Export failed: ${res.message}`; return; }
    saveFile(res);
  });

  // ---------- backup (in the export dialog) ----------
  // Not `disabled`, so that keyboard focus stays on a button.
  const busy = (id, on) => $(id).setAttribute('aria-disabled', String(on));
  const isBusy = (id) => $(id).getAttribute('aria-disabled') === 'true';

  async function showBackups() {
    const res = await api.getBackups();
    if (!res.success) {
      $('backup-state').textContent = '';
      $('backup-message').textContent = `Could not read the backups: ${res.message}`;
      return;
    }
    const latest = res.backups.length > 0;
    const size = latest ? (res.backups.find((b) => b.createdAt === res.newest) || res.backups[0]).size : 0;
    const text = latest
      ? `Last backup ${new Date(res.newest).toLocaleString()} (${size < 1e5 ? `${Math.ceil(size / 1000)} kB` : `${(size / 1e6).toFixed(1)} MB`}).`
      : 'No backup yet.';
    if (status?.demo) { $('backup-state').textContent = 'Backups are off in demo mode.'; return; }
    $('backup-state').textContent = res.enabled ? text : `${text} Nightly backups are off.`;
    busy('backup-download', !latest);
    if (res.error) $('backup-message').textContent = `Backup failed: ${res.error}`;
    else if (res.warning) $('backup-message').textContent = `Backup warning: ${res.warning}`;
  }

  $('backup-now').addEventListener('click', async () => {
    if (isBusy('backup-now')) return;
    busy('backup-now', true);
    $('backup-now').textContent = 'Backing up…';
    $('backup-message').textContent = '';
    const res = await api.createBackup();
    busy('backup-now', false);
    $('backup-now').textContent = 'Back up now';
    if (!res.success) $('backup-message').textContent = `No backup made: ${res.message}`;
    await showBackups();
    await poll(); // the banner follows the outcome
  });

  let downloading = false;
  $('backup-download').addEventListener('click', async () => {
    if (downloading || isBusy('backup-download')) return;
    downloading = true;
    $('backup-download').textContent = 'Preparing…';
    $('backup-message').textContent = '';
    const res = await api.fetchExport('/api/backup/download');
    downloading = false;
    $('backup-download').textContent = 'Download latest';
    if (res.success) saveFile(res);
    else $('backup-message').textContent = `Download failed: ${res.message}`;
  });

  // ---------- settings ----------
  // Form field id -> setting. Empty means not set (null).
  const SETTING_FIELDS = {
    'set-sex': 'sex', 'set-waist': 'waistCm', 'set-frequency': 'paFrequency', 'set-duration': 'paDuration',
    'set-intensity': 'paIntensity', 'set-maxhr': 'maxHeartRate', 'set-sleep': 'sleepNeedBaseMinutes',
  };
  const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6]; // Sunday is 0; box ids are set-day-<n>
  let settingsLoaded = false;

  async function openSettings() {
    closeDialog($('info-modal'));
    settingsLoaded = false;
    $('settings-message').textContent = '';
    $('settings-save').disabled = true;
    $('settings-form').reset();
    $('maxhr-hint').textContent = '';
    openDialog($('settings-modal'));
    const [res, { age }] = await Promise.all([api.getSettings(), latestScores()]);
    $('maxhr-hint').textContent = age == null
      ? 'No age in your profile yet, so there is no age-derived value.'
      : `Leave empty to use the age-derived value: ${Math.round(208 - 0.7 * age)} bpm.`;
    if (res.success === false) { $('settings-message').textContent = res.message; return; }
    for (const [id, key] of Object.entries(SETTING_FIELDS)) $(id).value = res[key] ?? '';
    for (const day of WEEKDAYS) $(`set-day-${day}`).checked = !!res.workDays?.includes(day);
    settingsLoaded = true;
    $('settings-save').disabled = false;
  }

  $('settings-btn').addEventListener('click', openSettings);
  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!settingsLoaded) return;
    const patch = { workDays: WEEKDAYS.filter((day) => $(`set-day-${day}`).checked) };
    for (const [id, key] of Object.entries(SETTING_FIELDS)) {
      const raw = $(id).value;
      if (key === 'sex') patch[key] = raw || null;
      else if (raw !== '') patch[key] = Number(raw);
      else if (key !== 'sleepNeedBaseMinutes') patch[key] = null;
    }
    $('settings-save').disabled = true;
    $('settings-message').textContent = '';
    const res = await api.saveSettings(patch);
    $('settings-save').disabled = false;
    if (res.success === false) { $('settings-message').textContent = res.message; return; }
    shown = null; // scores were recomputed
    await showView();
    closeDialog($('settings-modal'));
  });

  // ---------- connect dialog ----------
  loginBtn.addEventListener('click', async () => {
    const link = $('connect-link');
    link.removeAttribute('href');
    $('connect-url').value = '';
    $('connect-message').textContent = '';
    openDialog($('connect-modal'));
    const res = await api.startAuth();
    if (res.success) link.href = res.url;
    else $('connect-message').textContent = res.message;
    poll();
  });

  $('connect-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await api.completeAuth($('connect-url').value);
    if (!res.success) { $('connect-message').textContent = res.message; return; }
    closeDialog($('connect-modal'));
    poll();
  });

  // ---------- theme (light / dark) ----------
  const themeToggle = $('theme-toggle');

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    themeToggle.textContent = theme === 'light' ? '☀️' : '🌙';
    const label = theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode';
    themeToggle.setAttribute('data-tip', label);
    themeToggle.setAttribute('aria-label', label);
    try { localStorage.setItem('theme', theme); } catch { /* ignore */ }
  }

  let saved = null;
  try { saved = localStorage.getItem('theme'); } catch { /* ignore */ }
  if (saved !== 'light' && saved !== 'dark') {
    saved = window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  applyTheme(saved);
  themeToggle.addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
  });

  markTab();
  syncDate(); // a reload may have left a value in the field
  poll(); // scripts are at the end of the body, so the page is there
})();
