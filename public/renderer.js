// renderer.js — the app shell: header state, tabs, dialogs, theme and polling.
// Each tab lives in tabs/<id>.js and registers itself with UI.registerTab.
(function () {
  const { h } = UI;
  const $ = (id) => document.getElementById(id);
  const api = window.healthAPI;

  // Log uncaught errors to the browser console.
  window.addEventListener('error', (e) => console.error('[renderer error]', e.message));
  window.addEventListener('unhandledrejection', (e) => console.error('[renderer rejection]', e.reason && e.reason.message || e.reason));

  const daysSelect = $('days-select'), refreshBtn = $('refresh-btn');
  const loginBtn = $('login-btn'), logoutBtn = $('logout-btn');
  const view = $('view');

  let status = null;        // last /api/status reply
  let tab = UI.tabFromHash(location.hash);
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

  const context = () => ({ days: daysSelect.value, api, openInfo, openSettings });
  const title = () => h('h2', { class: 'page-title', text: UI.TABS.find((t) => t.id === tab).label });

  // The data version: a new sync, or backfill that matters to the range shown.
  const viewKey = () => [tab, daysSelect.value, status?.connected, status?.lastSyncAt,
    UI.backfillMark(status?.backfill, daysSelect.value)].join('|');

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
    if (key === shown) return;
    shown = key;
    const request = ++viewRequest;

    if (view.dataset.tab !== tab) {
      view.dataset.tab = tab;
      view.dataset.drawn = '';
      view.replaceChildren(title(), h('p', { class: 'loading', role: 'status', text: 'Loading…' }));
    }
    if (!definition) {
      view.replaceChildren(title(), UI.emptyState('Not built yet', 'This section arrives in a later update.', { big: true, icon: '🚧' }));
      return;
    }
    const range = `${tab}|${daysSelect.value}`;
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
    } catch (e) {
      if (request !== viewRequest) return;
      shown = null; // try again at the next poll
      console.warn(`[tab ${tab}] ${e.message}`);
      if (view.dataset.drawn === range) return; // keep what is on screen
      view.dataset.drawn = '';
      view.replaceChildren(title(), UI.emptyState('Could not load this section', e.message, { big: true, icon: '⚠' }));
    }
  }

  window.addEventListener('hashchange', () => {
    if (location.hash === '#main') return; // the skip link
    tab = UI.tabFromHash(location.hash);
    markTab();
    window.scrollTo(0, 0);
    showView();
  });

  // ---------- header and polling ----------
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
    loginBtn.hidden = live;
    logoutBtn.hidden = !connected;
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
    else if (isUpdating()) setUpdating(true, 'Updating…');
    else setUpdating(false, 'Updated ' + UI.relativeTime(lastSyncAt));
  }

  // Read the server status, redraw after new data, and schedule the next read.
  async function poll() {
    clearTimeout(pollTimer);
    const next = await api.status();
    clearTimeout(pollTimer); // a concurrent poll may have scheduled one
    if (next.success === false) {
      setUpdating(false, 'Cannot reach the server');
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
  const openers = new Map(); // dialog -> element to focus again

  function openDialog(dialog) {
    if (dialog.hidden) openers.set(dialog, document.activeElement);
    dialog.hidden = false;
    dialog.querySelector('.modal-close').focus();
  }
  function closeDialog(dialog) {
    if (dialog.hidden) return;
    dialog.hidden = true;
    const opener = openers.get(dialog);
    if (opener?.isConnected) opener.focus();
  }

  const dialogs = [
    ['info-modal', 'modal-close', 'modal-backdrop'],
    ['settings-modal', 'settings-close', 'settings-backdrop'],
    ['connect-modal', 'connect-close', 'connect-backdrop'],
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

  // The latest day's score details and the profile age, for the dialogs.
  async function latestScores() {
    const res = await api.getCachedInsights({ days: 1 });
    const data = res.success ? res.data : null;
    const age = Number(data?.dashboard?.profile.age);
    return { detail: data?.scores.today?.detail || {}, age: Number.isFinite(age) && age > 0 ? age : null };
  }

  // ---------- score explanations ----------
  const shownValue = (v, unit = '') => (v == null ? '—' : `${v}${unit}`);
  const percent = (v) => (v == null ? '—' : Math.round(v * 100) + '%');

  // Rows [label, value] of the latest inputs for an entry.
  function inputRows(key, d) {
    if (!d) return [];
    const rows = [];
    const add = (label, value) => rows.push([label, value]);
    const { fmtDuration, fmtDate } = UI;
    if (d.reason) add('Status', d.reason);
    if (d.missing?.length) add('Status', UI.missingText(d.missing));

    if (key === 'hrvStatus') {
      add('7-day mean', shownValue(d.mean7Ms, ' ms'));
      add('Normal range', d.lowMs == null ? '—' : `${d.lowMs}–${d.highMs} ms`);
      add('Readings', `${d.readings} this week, ${d.baselineReadings} in the baseline`);
    } else if (key === 'recovery') {
      const names = { hrv: 'HRV (ln)', restingHr: 'Resting HR', sleep: 'Sleep', respiratoryRate: 'Respiratory rate' };
      for (const c of d.components || []) {
        add(names[c.key] || c.key, `${c.z >= 0 ? '+' : ''}${c.z} SD · weight ${c.weight}`);
      }
    } else if (key === 'sleep') {
      add('Asleep', `${fmtDuration(d.asleepMin)} of ${fmtDuration(d.needMin)} need`);
      add('In bed', fmtDuration(d.inBedMin));
      add('Duration part', percent(d.components?.duration));
      add('Efficiency part', percent(d.components?.efficiency));
      add('Regularity part', percent(d.components?.regularity));
    } else if (key === 'sri') {
      add('Index', shownValue(d.value));
      add('Days with data', `${d.daysWithData} of 7`);
    } else if (key === 'load') {
      add('Load', shownValue(d.value, ' of 21'));
      add('TRIMP', shownValue(d.trimp));
      add('Minutes of heart rate', String(d.minutes));
      add('Sex', shownValue(d.sex));
      add('Resting HR', d.restingHr == null ? '—' : `${d.restingHr} bpm (${fmtDate(d.restingHrDate)})`);
      add('Max HR', d.maxHr == null ? '—' : `${d.maxHr} bpm (${d.maxHrSource === 'age' ? 'from age' : 'your setting'})`);
    } else if (key === 'fitnessAge') {
      add('Fitness age', d.value == null ? '—' : `${d.value} (range ${d.range.low}–${d.range.high})`);
      add('Estimated VO₂peak', shownValue(d.vo2, ' mL/kg/min'));
      add('Age', shownValue(d.age));
      add('Sex', shownValue(d.sex));
      add('Waist', shownValue(d.waistCm, ' cm'));
      add('Activity index', shownValue(d.pa));
      add('Resting HR (7-day median)', d.restingHr == null ? '—' : `${d.restingHr} bpm from ${d.restingHrDays} days`);
    }
    return rows;
  }

  const listOf = (lines) => h('ul', { class: 'info-list' }, lines.map((line) => h('li', { text: line })));

  function referenceList(numbers) {
    const wanted = window.INFO_CONTENT.references.filter((r) => numbers.includes(r.n));
    return h('ul', { class: 'info-list references' }, wanted.map((r) => {
      const text = [r.authors, r.title, r.journal, r.year].filter(Boolean).join('. ');
      return h('li', { text: `[${r.n}] ${text}${text ? '. ' : ''}${r.note ? r.note + ' ' : ''}` }, [
        r.url && h('a', { text: 'Open', href: r.url, target: '_blank', rel: 'noopener noreferrer' })]);
    }));
  }

  async function openInfo(key) {
    const info = window.INFO_CONTENT.stats[key];
    if (!info) return;
    const content = $('modal-content');
    const heading = (text) => h('h3', { text });
    const today = h('div');
    content.replaceChildren(
      h('h2', { id: 'info-title', text: info.title }), h('div', { class: 'modal-range', text: info.label }),
      heading('What it means'), h('p', { text: info.what }),
      heading('How it’s calculated'), listOf(info.how),
      heading('Inputs'), h('p', { text: info.inputs }), today,
      heading('Limits'), listOf(info.limits),
    );
    if (info.refs.length) content.append(heading('Sources'), referenceList(info.refs));
    // The sleep score builds on the regularity index.
    if (key === 'sleep') {
      const more = h('button', { type: 'button', class: 'gauge-action', text: 'About the Sleep Regularity Index' });
      more.addEventListener('click', () => openInfo('sri'));
      content.append(more);
    }
    openDialog($('info-modal'));
    const rows = inputRows(key, (await latestScores()).detail[key]);
    if (rows.length) {
      today.replaceChildren(heading('Inputs for the latest scored day'), h('ul', { class: 'breakdown' }, rows.map(([label, value]) => (
        h('li', {}, [h('span', { text: label }), h('span', { class: 'bk-val', text: value })])))));
    }
  }

  // ---------- settings ----------
  // Form field id -> setting. Empty means not set (null).
  const SETTING_FIELDS = {
    'set-sex': 'sex', 'set-waist': 'waistCm', 'set-frequency': 'paFrequency', 'set-duration': 'paDuration',
    'set-intensity': 'paIntensity', 'set-maxhr': 'maxHeartRate', 'set-sleep': 'sleepNeedBaseMinutes',
  };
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
    settingsLoaded = true;
    $('settings-save').disabled = false;
  }

  $('settings-btn').addEventListener('click', openSettings);
  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!settingsLoaded) return;
    const patch = {};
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
    themeToggle.title = label;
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
  poll(); // scripts are at the end of the body, so the page is there
}());
