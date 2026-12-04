// charts.js — shared helpers for the shell and the tabs: formatters, the tab
// registry, DOM builders and hand-drawn SVG charts. Colours come from CSS
// classes, so a theme change needs no redraw. The pure helpers are also loaded
// by the tests (module.exports).
(() => {
  // ---------- formatters ----------
  const asDate = (iso) => new Date(iso.length === 10 ? iso + 'T00:00:00' : iso);
  function fmtDate(iso) {
    return iso ? asDate(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '—';
  }
  function fmtDateYear(iso) {
    return iso ? asDate(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
  }
  function fmtClock(iso, timeZone) {
    return iso == null ? '—'
      : new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone });
  }
  function fmtDuration(min) {
    if (min == null) return '—';
    const total = Math.round(min);
    const hours = Math.floor(total / 60), m = total % 60;
    return hours ? `${hours}h ${m}m` : `${m}m`;
  }
  function fmtNum(v) {
    if (v == null || !Number.isFinite(v)) return '—';
    if (Math.abs(v) >= 1000) return Math.round(v).toLocaleString();
    if (Math.abs(v) >= 100) return String(Math.round(v));
    return String(Math.round(v * 10) / 10);
  }
  // Minutes per km, from active time where the workout has it.
  function paceText({ distanceM, activeMin, durationMin }) {
    const min = activeMin || durationMin;
    if (!(distanceM > 0 && min > 0)) return '—';
    const secs = Math.round((min * 60000) / distanceM);
    return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} /km`;
  }
  const titleCase = (s) => (s || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

  function relativeTime(iso, now = Date.now()) {
    if (!iso) return 'never';
    const secs = Math.round((now - Date.parse(iso)) / 1000);
    if (secs < 45) return 'just now';
    if (secs < 90) return '1 min ago';
    if (secs < 3600) return `${Math.round(secs / 60)} min ago`;
    if (secs < 5400) return '1 hour ago';
    if (secs < 86400) return `${Math.round(secs / 3600)} hours ago`;
    const days = Math.round(secs / 86400);
    return days === 1 ? '1 day ago' : `${days} days ago`;
  }

  // ---------- scales and series ----------
  // Round tick values that cover [min, max], about `count` steps.
  function niceTicks(min, max, count = 4) {
    if (min === max) { min -= 1; max += 1; }
    const raw = (max - min) / count;
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = power * (power >= 10 ? [1, 2, 2.5, 5, 10] : [1, 2, 5, 10]).find((m) => m * power >= raw - 1e-12);
    const ticks = [];
    const last = Math.ceil(max / step - 1e-9);
    for (let i = Math.floor(min / step + 1e-9); i <= last; i++) ticks.push(Number((i * step).toPrecision(12)));
    return ticks;
  }

  function datesBetween(from, to) {
    const dates = [];
    for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) dates.push(new Date(t).toISOString().slice(0, 10));
    return dates;
  }

  // One point per calendar date between the first and last row, so that missing
  // days show as gaps.
  function calendarSeries(rows, pick) {
    if (!rows.length) return [];
    const byDate = new Map(rows.map((r) => [r.date, pick(r)]));
    const sorted = [...byDate.keys()].sort();
    return datesBetween(sorted[0], sorted.at(-1)).map((date) => ({ date, value: byDate.get(date) ?? null }));
  }

  // Up to `count` indexes of 0..n-1, evenly spread, with both ends.
  function labelIndexes(n, count) {
    if (n <= count) return Array.from({ length: Math.max(0, n) }, (_, i) => i);
    return Array.from({ length: count }, (_, i) => Math.round((i * (n - 1)) / (count - 1)));
  }

  // Tick labels with as many decimals as the step between ticks needs.
  function tickLabels(ticks) {
    const step = ticks.length > 1 ? ticks[1] - ticks[0] : 0;
    let decimals = 0;
    while (decimals < 6 && Math.abs(step * 10 ** decimals - Math.round(step * 10 ** decimals)) > 1e-6) decimals++;
    return ticks.map((t) => t.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }));
  }

  // Index groups of consecutive known values; with positions `at`, a step longer
  // than `maxGap` also starts a new group.
  function runs(values, at, maxGap = Infinity) {
    const found = [];
    let current = null;
    values.forEach((v, i) => {
      if (!Number.isFinite(v)) { current = null; return; }
      if (!current || (at && at[i] - at[i - 1] > maxGap)) {
        current = [];
        found.push(current);
      }
      current.push(i);
    });
    return found;
  }

  // [{type, startMin, endMin}] of one night, from the reported segments only.
  function sleepSegments(s) {
    const ms = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? t : null; };
    if (!s?.stageTimeline?.length) return [];
    const startMs = ms(s.start), endMs = ms(s.end);
    let cursor = 0;
    const out = [];
    for (const seg of s.stageTimeline) {
      const mins = Number(seg.minutes || 0);
      if (!seg.type || mins <= 0) continue;
      let startMin = cursor, endMin = cursor + mins;
      if (startMs != null && ms(seg.start) != null) startMin = (ms(seg.start) - startMs) / 60000;
      if (startMs != null && ms(seg.end) != null) endMin = (ms(seg.end) - startMs) / 60000;
      if (endMin <= startMin) endMin = startMin + mins;
      cursor = endMin;
      out.push({ type: seg.type, startMin: Math.max(0, startMin), endMin: Math.max(0, endMin) });
    }
    out.sort((a, b) => a.startMin - b.startMin);
    const total = s.durationMin
      || (startMs != null && endMs != null ? Math.max(1, Math.round((endMs - startMs) / 60000)) : 0);
    return out.filter((x) => x.endMin > x.startMin && (!total || x.startMin < total))
      .map((x) => ({ ...x, endMin: total ? Math.min(x.endMin, total) : x.endMin }));
  }

  // Average the values of each `size` dates when there are more than `max`.
  // A group without any value stays null.
  function binBars(x, values, max) {
    const size = Math.max(1, Math.ceil(x.length / Math.max(1, max)));
    if (size === 1) return { size, x, values };
    const starts = Array.from({ length: Math.ceil(x.length / size) }, (_, i) => i * size);
    return {
      size,
      x: starts.map((i) => x[i]),
      values: values.map((column) => starts.map((i) => {
        const known = column.slice(i, i + size).filter(Number.isFinite);
        return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
      })),
    };
  }

  // Changes when a tab showing `days` should be redrawn because of the backfill:
  // when it finishes, or when it reaches into the range shown.
  function backfillMark(backfill, days, today = new Date().toISOString().slice(0, 10)) {
    if (backfill?.done) return 'done';
    const oldest = backfill?.oldest;
    if (!oldest) return 'pending';
    if (days === 'all') return oldest;
    const start = new Date(Date.parse(today) - (Number(days) - 1) * 86400000).toISOString().slice(0, 10);
    return oldest > start ? oldest : 'covered';
  }

  // next() starts a request and returns a check that no later one has started.
  function latestOnly() {
    let newest = 0;
    return () => { const mine = ++newest; return () => mine === newest; };
  }

  function pageInfo(total, limit, offset) {
    const at = total ? Math.min(offset, Math.floor((total - 1) / limit) * limit) : 0;
    return {
      offset: at, from: total ? at + 1 : 0, to: Math.min(total, at + limit),
      prev: at > 0, next: at + limit < total,
    };
  }

  // ---------- tab data ----------
  // The device's waveform samples in mV, or null without a scaling factor.
  function millivolts(waveform, scaling) {
    const factor = Number(scaling);
    return factor > 0 ? waveform.map((v) => v / factor) : null;
  }

  // Step samples summed per hour from `start` to `end` (a day has 23 to 25).
  function hourBins(samples, start, end) {
    const from = Date.parse(start);
    const bins = Array.from({ length: Math.ceil((Date.parse(end) - from) / 3600000) },
      (_, i) => ({ at: from + i * 3600000, steps: null }));
    for (const { minute, steps } of samples) {
      const bin = bins[Math.floor((Date.parse(minute) - from) / 3600000)];
      if (bin) bin.steps = (bin.steps || 0) + steps;
    }
    return bins;
  }

  // The sum of the active minutes of every activity level, or null.
  const activeMinutes = (levels) => (levels ? Object.values(levels).reduce((a, b) => a + b, 0) : null);

  const shiftDate = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);

  // Today by the browser's clock.
  const localToday = () => new Date().toLocaleDateString('en-CA');
  // A whole, real date that is not in the future, and so can be shown.
  const pickableDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= '1970' && v <= localToday()
    && !Number.isNaN(Date.parse(v)) && shiftDate(v, 0) === v;

  // ---------- score inputs ----------
  const shownValue = (v, unit = '') => (v == null ? '—' : `${v}${unit}`);
  const percent = (v) => (v == null ? '—' : Math.round(v * 100) + '%');

  // The settings an Info entry uses, as [label, value] rows.
  function settingRows(key, settings, age) {
    const set = (v, unit = '') => (v == null ? 'Not set' : `${v}${unit}`);
    const sex = ['Sex', set(settings.sex)];
    if (key === 'sleep' || key === 'sleepDebt') return [['Sleep need', fmtDuration(settings.sleepNeedBaseMinutes)]];
    if (key === 'socialJetlag' || key === 'weekdays') {
      // Monday first; Sunday is 0.
      const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
        .filter((_, i) => settings.workDays?.includes((i + 1) % 7));
      return [['Work days', names.join(', ') || 'None']];
    }
    if (key === 'load') {
      const maxHr = settings.maxHeartRate != null ? `${settings.maxHeartRate} bpm, your setting`
        : age > 0 ? `${Math.round(208 - 0.7 * age)} bpm, from age` : 'Not set, and no age in the profile';
      return [sex, ['Max heart rate', maxHr]];
    }
    if (key === 'fitnessAge') {
      const answers = [settings.paFrequency, settings.paDuration, settings.paIntensity];
      return [sex, ['Waist', set(settings.waistCm, ' cm')], ['Activity answers', answers.some((a) => a == null)
        ? 'Not complete' : `${answers.join(' × ')} = ${answers.reduce((a, b) => a * b)}`]];
    }
    return [];
  }

  // The inputs of a score's latest day, as [label, value] rows.
  function inputRows(key, d) {
    if (!d) return [];
    const rows = [];
    const add = (label, value) => rows.push([label, value]);
    if (d.reason) add('Status', d.reason);
    if (d.missing?.length) add('Status', missingText(d.missing));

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

  // ---------- header texts ----------
  function backfillText(b) {
    const refused = b?.refused?.length
      ? `Google refused ${b.refused.join(', ')}; it is asked again on a later day.` : null;
    if (!b || b.done) return refused && `History is incomplete. ${refused}`;
    const state = fetchText(b);
    return refused ? `${state}. ${refused}` : state;
  }

  function fetchText(b) {
    const reached = b.oldest ? `back to ${fmtDateYear(b.oldest)}, ` : '';
    const target = b.target ? `aiming for ${fmtDateYear(b.target)}` : 'older days still to come';
    if (b.error) return `History fetch paused: ${reached}${target}. ${b.error}`;
    return `${b.running ? 'Fetching history' : 'History still to fetch'}: ${reached}${target}`;
  }

  function trackerText(t, now = Date.now()) {
    if (!t) return null;
    const battery = t.batteryLevel != null ? `battery ${t.batteryLevel}%`
      : t.batteryStatus ? `battery ${String(t.batteryStatus).toLowerCase()}` : null;
    return [t.name || 'Tracker', battery, t.lastSyncTime && `synced with phone ${relativeTime(t.lastSyncTime, now)}`]
      .filter(Boolean).join(' · ');
  }

  // The device's own result, never interpreted.
  function noticeText(notice) {
    if (!notice) return null;
    if (notice.type === 'ecg') {
      const result = String(notice.result || '').replace(/_/g, ' ').toLowerCase();
      return `ECG on ${fmtDate(notice.start)} reported by the device as: ${result}.`;
    }
    return `Your device sent an irregular rhythm notification on ${fmtDate(notice.start)}.`;
  }

  // The vitals watch's flag and wording; null when there is nothing to point out.
  function vitalsNotice(vitals) {
    const word = { alert: 'Alert', warning: 'Warning' }[vitals?.level];
    return word ? {
      word,
      title: 'Your body looks different from usual.',
      causes: 'Stress, alcohol, travel and hard exercise can cause this.',
    } : null;
  }

  // ---------- tabs ----------
  const TABS = [
    ['home', 'Home'], ['sleep', 'Sleep'], ['rhythm', 'Heart rhythm'], ['recovery', 'Recovery'],
    ['training', 'Training'], ['activity', 'Activity'], ['day', 'Day'], ['body', 'Body'], ['trends', 'Trends'],
    ['info', 'Info'],
  ].map(([id, label]) => ({ id, label }));
  const known = new Set(TABS.map((t) => t.id));
  const registry = new Map();

  // '#tab' or '#tab/section'.
  const hashParts = (hash) => String(hash).slice(1).split('/');
  const tabFromHash = (hash) => (known.has(hashParts(hash)[0]) ? hashParts(hash)[0] : 'home');
  const sectionFromHash = (hash) => (known.has(hashParts(hash)[0]) && hashParts(hash)[1]) || null;

  // A tab file calls this once: { load?(api, {days}) -> data,
  // render(root, data, ctx), offline? (usable without a connection) }.
  // ctx = { days, api, openInfo(key), openSettings(), redraw() }.
  function registerTab(id, definition) {
    if (!known.has(id)) throw new Error(`Unknown tab: ${id}`);
    registry.set(id, definition);
  }
  const getTab = (id) => registry.get(id);

  // The data of an API reply, or an Error with its message.
  async function ok(reply) {
    const res = await reply;
    if (res.success === false) throw new Error(res.message || 'Request failed');
    return res.data;
  }

  // ---------- DOM ----------
  function h(tag, opts = {}, children = []) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(opts)) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = value;
      else el.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children) if (child != null && child !== false) el.append(child);
    return el;
  }

  // In place of a tab's content when the chosen day has nothing to show.
  const noDataForDay = (date) => emptyState(`No data for ${fmtDateYear(date)}`,
    'Nothing is stored for the days shown up to this date. Pick a later date, or choose Latest.',
    { big: true, icon: '○' });

  function svg(tag, attrs = {}, children = []) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null) continue;
      if (key === 'text') el.textContent = value;
      else el.setAttribute(key, value);
    }
    for (const child of children) if (child) el.append(child);
    return el;
  }

  const section = (title) => h('h2', { class: 'section-title', text: title });

  function card(title, { sub, wide, extra } = {}) {
    return h('section', { class: 'card' + (wide ? ' wide' : '') }, [
      title && h('div', { class: 'card-head' }, [h('h3', { class: 'label', text: title }), extra]),
      sub && h('p', { class: 'sub', text: sub }),
    ]);
  }

  function emptyState(title, text, { icon = '○', big = false } = {}) {
    return h('div', { class: 'empty-state' + (big ? ' big' : '') }, [
      h('span', { class: 'empty-icon', text: icon, 'aria-hidden': 'true' }),
      h('strong', { text: title }),
      text && h('p', { text }),
    ]);
  }

  // A card that says there is no data.
  function emptyCard(title, text, opts) {
    const el = card(title, opts);
    el.append(emptyState('No data yet', text));
    return el;
  }

  function stat(label, value, unit, sub) {
    return h('div', { class: 'stat' }, [
      h('span', { class: 'stat-label', text: label }),
      h('b', { text: value }, [unit && value !== '—' ? h('span', { class: 'unit', text: ' ' + unit }) : null]),
      sub && h('span', { class: 'stat-label', text: sub }),
    ]);
  }
  const stats = (items) => h('div', { class: 'stats' }, items.filter(Boolean));

  function table(headers, rows, caption) {
    return h('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': caption }, [
      h('table', {}, [
        h('caption', { class: 'visually-hidden', text: caption }),
        h('thead', {}, [h('tr', {}, headers.map((t) => h('th', { scope: 'col', text: t })))]),
        h('tbody', {}, rows.map((row) => h('tr', {}, row.map((cell) => h('td', { text: cell }))))),
      ]),
    ]);
  }

  // The values behind a chart, built only when opened.
  function dataTable(headers, rows, caption) {
    const details = h('details', { class: 'chart-data' }, [h('summary', { text: 'Show values' })]);
    details.dataset.key = caption;
    details.fill = () => {
      if (details.childElementCount === 1) details.append(table(headers, rows(), caption));
    };
    details.addEventListener('toggle', () => { if (details.open) details.fill(); });
    return details;
  }

  // ---------- charts ----------
  // Draw at the real width, so that text stays readable on narrow screens.
  function responsive(draw, className = 'chart') {
    const box = h('div', { class: className });
    let width = 0;
    new ResizeObserver(() => {
      // In the next frame: drawing changes the size being observed.
      requestAnimationFrame(() => {
        const next = Math.floor(box.clientWidth);
        if (!next || next === width) return;
        width = next;
        box.replaceChildren(...[draw(width)].flat());
      });
    }).observe(box);
    return box;
  }

  let patternCount = 0;
  // Fill patterns, so that series differ by more than colour.
  const PATTERNS = {
    dots: () => [svg('circle', { cx: 2, cy: 2, r: 1.4, class: 'pattern-mark' })],
    diagonal: () => [svg('path', { d: 'M-1 7L7 -1M-1 1L1 -1M5 7L7 5', class: 'pattern-line' })],
    lines: () => [svg('path', { d: 'M0 3H6', class: 'pattern-line' })],
  };
  function filled(attrs, cls, pattern) {
    if (!pattern) return [svg('rect', { ...attrs, class: cls })];
    const id = `pattern-${++patternCount}`;
    return [
      svg('pattern', { id, width: 6, height: 6, patternUnits: 'userSpaceOnUse' }, PATTERNS[pattern]()),
      svg('rect', { ...attrs, class: cls }),
      svg('rect', { ...attrs, fill: `url(#${id})` }),
    ];
  }

  // A point of a series: a circle unless it names another marker.
  function point(marker, cx, cy, r, attrs) {
    if (marker === 'square') return svg('rect', { x: cx - r, y: cy - r, width: 2 * r, height: 2 * r, ...attrs });
    if (marker === 'triangle') {
      const s = r * 1.4;
      return svg('polygon', { points: `${cx},${cy - s} ${cx + s},${cy + s * 0.75} ${cx - s},${cy + s * 0.75}`, ...attrs });
    }
    return svg('circle', { cx, cy, r, ...attrs });
  }

  // items: [{name, cls, kind: 'line'|'dash'|'dot'|'box'|'band', pattern}]
  function legend(items) {
    return h('ul', { class: 'legend' }, items.map((item) => {
      const mark = svg('svg', { width: 18, height: 12, 'aria-hidden': 'true', focusable: 'false' });
      if (item.kind === 'box') mark.append(...filled({ x: 3, y: 0, width: 12, height: 12, rx: 2 }, item.cls, item.pattern));
      else if (item.kind === 'band') mark.append(svg('rect', { x: 0, y: 1, width: 18, height: 10, class: 'chart-band' }));
      else if (item.kind === 'reference') mark.append(svg('line', { x1: 0, y1: 6, x2: 18, y2: 6, class: 'chart-reference' }));
      else if (item.kind === 'zero') mark.append(svg('rect', { x: 3, y: 8, width: 12, height: 3, class: 'bar-zero' }));
      else if (item.kind === 'dot') mark.append(svg('circle', { cx: 9, cy: 6, r: 3, class: 'chart-dot ' + item.cls }));
      else {
        const style = item.kind === 'dash' ? ' dashed' : item.stroke ? ` ${item.stroke}` : '';
        mark.append(svg('line', { x1: 0, y1: 6, x2: 18, y2: 6, class: `chart-line ${item.cls}${style}` }));
        if (item.marker) mark.append(point(item.marker, 9, 6, 3, { class: 'chart-dot ' + item.cls }));
      }
      return h('li', {}, [mark, h('span', { text: item.name })]);
    }));
  }

  // The frame shared by the charts: y gridlines and labels, x labels.
  function frame(width, { height, ticks, xLabels, xTitle, label }) {
    const left = 44, right = 12, top = 8, bottom = 38;
    const plotW = Math.max(10, width - left - right), plotH = height - top - bottom;
    const root = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });
    const lo = ticks[0], hi = ticks.at(-1);
    const y = (v) => top + (1 - (v - lo) / (hi - lo)) * plotH;
    const texts = tickLabels(ticks);
    for (const [n, t] of ticks.entries()) {
      root.append(
        svg('line', { x1: left, x2: left + plotW, y1: y(t), y2: y(t), class: 'chart-grid' }),
        svg('text', { x: left - 6, y: y(t) + 3.5, 'text-anchor': 'end', class: 'chart-label', text: texts[n] }),
      );
    }
    for (const { at, text, anchor } of xLabels(plotW)) {
      root.append(svg('text', { x: left + at, y: height - 21, 'text-anchor': anchor, class: 'chart-label', text }));
    }
    root.append(svg('text', { x: left + plotW / 2, y: height - 4, 'text-anchor': 'middle', class: 'chart-label axis-title', text: xTitle }));
    return { root, left, top, plotW, plotH, y };
  }

  const anchorFor = (i, n) => (n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle');

  function summaryOf(title, unit, series) {
    const parts = series.map((s) => {
      const values = s.values.filter(Number.isFinite);
      return values.length
        ? `${s.name}: ${values.length} values from ${fmtNum(Math.min(...values))} to ${fmtNum(Math.max(...values))}`
        : `${s.name}: no values`;
    });
    return `${title}${unit ? ` (${unit})` : ''}. ${parts.join('; ')}.`;
  }

  function figure({ unit, items, plot, headers, rows, title }) {
    return h('figure', { class: 'figure' }, [
      h('figcaption', { class: 'chart-unit', text: unit ? `${title} (${unit})` : title }),
      items.length > 0 && legend(items),
      plot,
      dataTable(headers, rows, `${title} values`),
    ]);
  }

  // x: dates 'YYYY-MM-DD', or instants in ms with `time: true`.
  // series: [{name, values, cls, dash, dots (dots only), pointsOnly,
  //   stroke: 'dotted'|'dash-dot', marker: 'circle'|'square'|'triangle'}]
  // band: {name, low: [], high: []}
  // reference: {name, value}, a horizontal line. maxGap (ms, time charts) breaks lines.
  // domain: [first, last] instants of a time axis. A series with `connect` is
  // drawn across missing values.
  function lineChart({ title, unit = '', x, series, band, reference, time = false, maxGap, domain, timeZone, height = 220 }) {
    const all = [...series.flatMap((s) => s.values), ...(band ? [...band.low, ...band.high] : [])]
      .filter(Number.isFinite);
    if (!all.length) return emptyState('No data yet', `${title}: nothing to chart in this range.`);
    if (Number.isFinite(reference?.value)) all.push(reference.value);
    const ticks = niceTicks(Math.min(...all), Math.max(...all), 4);
    const clock = (t) => fmtClock(t, timeZone);
    const xText = time ? clock : fmtDate;
    const format = time ? clock : (t) => t;
    const [start, end] = domain || [x[0], x.at(-1)];

    const draw = (width) => {
      const at = (i, plotW) => {
        if (time && domain) return ((x[i] - start) / (end - start || 1)) * plotW;
        if (x.length === 1) return plotW / 2;
        return time ? ((x[i] - start) / (end - start || 1)) * plotW : (i / (x.length - 1)) * plotW;
      };
      const f = frame(width, {
        height, ticks, xTitle: time ? 'Time' : 'Date', label: summaryOf(title, unit, series),
        xLabels: (plotW) => {
          const count = width < 420 ? 3 : 5;
          if (domain) {
            // Evenly spread over the whole span, wherever the samples are.
            return Array.from({ length: count }, (_, n) => ({
              at: (n / (count - 1)) * plotW, text: xText(start + ((end - start) * n) / (count - 1)), anchor: anchorFor(n, count),
            }));
          }
          const picked = labelIndexes(x.length, count);
          return picked.map((i, n) => ({ at: at(i, plotW), text: xText(x[i]), anchor: anchorFor(n, picked.length) }));
        },
      });
      const px = (i) => f.left + at(i, f.plotW);
      if (band) {
        for (const run of runs(band.low.map((v, i) => (Number.isFinite(band.high[i]) ? v : null)))) {
          // A single day still shows as a short strip.
          const ends = run.length > 1 ? run.map((i) => [px(i), i]) : [[px(run[0]) - 3, run[0]], [px(run[0]) + 3, run[0]]];
          const upper = ends.map(([xx, i]) => `${xx},${f.y(band.high[i])}`);
          const lower = ends.map(([xx, i]) => `${xx},${f.y(band.low[i])}`).reverse();
          f.root.append(svg('polygon', { points: [...upper, ...lower].join(' '), class: 'chart-band' }));
        }
      }
      if (Number.isFinite(reference?.value)) {
        f.root.append(svg('line', {
          x1: f.left, x2: f.left + f.plotW, y1: f.y(reference.value), y2: f.y(reference.value), class: 'chart-reference',
          'data-tip': `${reference.name}: ${fmtNum(reference.value)} ${unit}`,
        }));
      }
      for (const s of series) {
        const known = s.values.map((v, i) => (Number.isFinite(v) ? i : null)).filter((i) => i != null);
        const grouped = s.connect ? [known].filter((run) => run.length) : runs(s.values, time ? x : null, maxGap);
        const dense = (s.connect ? known.length : x.length) > 60;
        for (const run of grouped) {
          if (!s.pointsOnly && run.length > 1) {
            f.root.append(svg('path', {
              d: run.map((i, n) => `${n ? 'L' : 'M'}${px(i).toFixed(1)} ${f.y(s.values[i]).toFixed(1)}`).join(''),
              class: `chart-line ${s.cls}${s.dash ? ' dashed' : s.stroke ? ` ${s.stroke}` : ''}`,
            }));
          }
          // Dots for point series, short ranges and values with no neighbour.
          if (s.pointsOnly || run.length === 1 || (!dense && !s.dash)) {
            for (const i of run) {
              f.root.append(point(s.marker, px(i), f.y(s.values[i]), dense ? 1.8 : 3, { class: 'chart-dot ' + s.cls,
                'data-tip-title': format(x[i]), 'data-tip': `${s.name ? `${s.name}: ` : ''}${fmtNum(s.values[i])} ${unit}`,
              }));
            }
          }
        }
      }
      return f.root;
    };

    const items = series.length > 1 || band
      ? series.map((s) => ({ name: s.name, cls: s.cls, kind: s.pointsOnly ? 'dot' : s.dash ? 'dash' : 'line',
        stroke: s.stroke, marker: s.marker })) : [];
    if (band) items.push({ name: band.name, kind: 'band' });
    if (Number.isFinite(reference?.value)) {
      if (!items.length) items.push({ name: series[0].name, cls: series[0].cls, kind: 'line' });
      items.push({ name: `${reference.name} ${fmtNum(reference.value)}`, kind: 'reference' });
    }
    const rows = () => x.map((value, i) => [
      time ? clock(value) : fmtDateYear(value),
      ...series.map((s) => fmtNum(s.values[i])),
      ...(band ? [Number.isFinite(band.low[i]) ? `${fmtNum(band.low[i])}–${fmtNum(band.high[i])}` : '—'] : []),
    ]).filter((row) => row.slice(1).some((cell) => cell !== '—')).reverse();
    return figure({
      title, unit, items, rows, plot: responsive(draw),
      headers: [time ? 'Time' : 'Date', ...series.map((s) => s.name), ...(band ? [band.name] : [])],
    });
  }

  // Bars per date, stacked bottom to top in the order of `series`. A zero has a
  // mark on the baseline; a date without data has nothing. Too many dates for
  // the width are averaged in groups.
  // series: [{name, values, cls, pattern}]
  // x is dates unless `xAxis` {title, label(value), row(value), every} says
  // otherwise; then no groups are averaged. `every` labels each bar.
  function barChart({ title, unit = '', x, series, height = 220, valueFormat = fmtNum, xAxis }) {
    const axis = xAxis || { title: 'Date', label: fmtDate, row: fmtDateYear };
    const hasValue = (columns, i) => columns.some((v) => Number.isFinite(v[i]));
    const daily = series.map((s) => s.values);
    const present = x.map((_, i) => hasValue(daily, i));
    if (!present.some(Boolean)) return emptyState('No data yet', `${title}: nothing to chart in this range.`);
    const totalAt = (columns, i) => columns.reduce((sum, v) => sum + (v[i] || 0), 0);
    const note = h('p', { class: 'chart-unit', hidden: true });

    const draw = (width) => {
      const bins = binBars(x, daily, xAxis ? x.length : Math.floor((width - 56) / 3));
      note.hidden = bins.size === 1;
      note.textContent = `Each bar is the daily average of ${bins.size} days.`;
      const ticks = niceTicks(0, Math.max(...bins.x.map((_, i) => totalAt(bins.values, i))) || 1, 4);
      const f = frame(width, {
        height, ticks, xTitle: axis.title, label: summaryOf(title, unit, series),
        xLabels: (plotW) => {
          const slot = plotW / bins.x.length;
          const picked = labelIndexes(bins.x.length, axis.every ? bins.x.length : width < 420 ? 3 : 5);
          return picked.map((i, n) => ({ at: (i + 0.5) * slot, text: axis.label(bins.x[i]),
            anchor: axis.every ? 'middle' : anchorFor(n, picked.length) }));
        },
      });
      const slot = f.plotW / bins.x.length;
      const barW = Math.min(28, slot * 0.72);
      bins.x.forEach((date, i) => {
        if (!hasValue(bins.values, i)) return;
        const left = f.left + i * slot + (slot - barW) / 2;
        let base = 0;
        const group = svg('g', {
          'data-tip-title': `${bins.size > 1 ? `${bins.size} days from ` : ''}${axis.label(date)}`,
          'data-tip': series.map((s, n) => `${s.name}: ${valueFormat(bins.values[n][i])}`).join('\n'),
        });
        series.forEach((s, n) => {
          const v = bins.values[n][i];
          if (!(v > 0)) return;
          const top = f.y(base + v);
          group.append(...filled({
            x: left, y: top, width: barW, height: Math.max(0.5, f.y(base) - top),
          }, s.cls, barW >= 5 ? s.pattern : null));
          base += v;
        });
        if (!base) group.append(svg('rect', { x: left, y: f.y(0) - 3, width: barW, height: 3, class: 'bar-zero' }));
        f.root.append(group);
      });
      return f.root;
    };

    const items = series.length > 1 ? series.map((s) => ({ name: s.name, cls: s.cls, pattern: s.pattern, kind: 'box' })) : [];
    if (x.some((_, i) => present[i] && !totalAt(daily, i))) items.push({ name: 'Zero (a gap means no data)', kind: 'zero' });
    return figure({
      title, unit, items, plot: h('div', {}, [responsive(draw), note]),
      headers: [axis.title, ...series.map((s) => s.name)],
      rows: () => x.map((date, i) => [axis.row(date), ...series.map((s) => valueFormat(s.values[i]))])
        .filter((_, i) => present[i])[xAxis ? 'slice' : 'reverse'](),
    });
  }

  // Small bars of the latest values; `points` oldest first.
  // The last 30 days up to the newest point; a day without a value is a gap.
  function sparkline(points, cls, label) {
    const days = calendarSeries(points, (p) => p.value).slice(-30);
    const values = days.map((p) => p.value).filter(Number.isFinite);
    if (values.length < 2) return null; // one bar shows no trend
    const max = Math.max(...values), min = Math.min(...values), range = max - min || 1;
    return h('div', {
      class: 'spark ' + cls, role: 'img',
      'aria-label': `${label}: ${values.length} values in ${days.length} days, from ${fmtNum(min)} to ${fmtNum(max)}`,
    }, days.map((p) => {
      const known = Number.isFinite(p.value);
      const bar = h('div', { class: known ? 'bar' : 'bar gap', 'data-tip': `${fmtDate(p.date)}: ${known ? fmtNum(p.value) : 'no data'}` });
      bar.style.height = known ? `${12 + ((p.value - min) / range) * 88}%` : '0';
      return bar;
    }));
  }

  // ---------- scores ----------
  const HRV_STATES = {
    below: { label: 'below', cat: 'low', advice: 'Go easier', mark: '▼' },
    within: { label: 'within', cat: 'high', advice: 'Train as planned', mark: '●' },
    above: { label: 'above', cat: 'moderate', advice: '', mark: '▲' },
  };
  // What each missing input is called, and whether Settings can supply it.
  const MISSING = {
    sex: ['sex', true], waist: ['waist size', true], activity: ['activity answers', true],
    age: ['age from your Google profile', false], restingHr: ['resting heart rate', false],
    maxHr: ['max heart rate or profile age', true], heartRate: ['heart rate samples for this day', false],
  };
  const missingText = (keys) => 'Needs ' + keys.map((k) => MISSING[k]?.[0] || k).join(', ');
  const needsSettings = (keys) => keys.some((k) => MISSING[k]?.[1]);

  function infoButton(label, key, openInfo) {
    const info = window.INFO_CONTENT?.stats?.[key];
    // An "i" without its own ring: the button is the ring.
    const button = h('button', {
      type: 'button', class: 'info-btn', 'aria-label': `About ${label}`,
      'data-tip-title': info?.title || label, 'data-tip': info?.what || `About ${label}`,
      'data-tip-foot': [info?.label, 'click for details'].filter(Boolean).join(' · '),
    }, [svg('svg', { viewBox: '0 0 16 16', width: 12, height: 12, 'aria-hidden': 'true' }, [
      svg('circle', { cx: 8, cy: 3, r: 1.9, class: 'info-dot' }),
      svg('path', { d: 'M8 7.5V14', class: 'info-stem' }),
    ])]);
    button.addEventListener('click', () => openInfo(key));
    return button;
  }

  // A ring filled to value/max with `text` in the middle; "n/a" without a value.
  // link: {href, text} makes the whole card a link to a tab.
  function gaugeCard({ label, infoKey, value, max, text, unit, category, cls, subs = [], link, openInfo, onSettings }) {
    const size = 132, stroke = 12, r = (size - stroke) / 2, c = size / 2;
    const circ = 2 * Math.PI * r;
    const ring = svg('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' }, [
      svg('circle', { cx: c, cy: c, r, class: 'ring-track', 'stroke-width': stroke }),
      value != null && svg('circle', {
        cx: c, cy: c, r, class: `ring-value ${category ? 'ring-' + category : cls || ''}`, 'stroke-width': stroke,
        'stroke-dasharray': circ.toFixed(2),
        'stroke-dashoffset': (circ * (1 - Math.max(0, Math.min(1, value / max)))).toFixed(2),
      }),
    ]);
    const num = value == null ? h('div', { class: 'num', text: 'n/a' })
      : h('div', { class: text ? 'num word' : 'num', text: text || String(value) }, [
        unit && h('span', { class: 'u', text: ' ' + unit })]);
    let button = null;
    if (onSettings) {
      button = h('button', { type: 'button', class: 'gauge-action', text: 'Open settings' });
      button.addEventListener('click', onSettings);
    }
    return h('section', { class: 'gauge-card' + (value == null ? ' empty-gauge' : '') }, [
      h('h3', { class: 'label' }, [h('span', { text: label }), infoKey && infoButton(label, infoKey, openInfo)]),
      h('div', { class: 'gauge-ring' }, [ring, h('div', { class: 'gauge-center' }, [
        num, category && h('div', { class: 'cat cat-' + category, text: category }),
      ])]),
      ...subs.filter(Boolean).map((sub) => h('p', { class: 'gsub', text: sub })),
      button,
      link && h('a', { class: 'card-link', href: link.href, text: link.text }),
    ]);
  }

  function hrvCard(detail, opts) {
    const state = detail && HRV_STATES[detail.status];
    let subs;
    if (state) {
      subs = [state.advice, `7-day mean ${detail.mean7Ms} ms`, `normal ${detail.lowMs}–${detail.highMs} ms`];
    } else if (detail) {
      subs = [
        detail.mean7Ms != null ? `7-day mean ${detail.mean7Ms} ms` : `${detail.readings} of 4 readings in the last 7 days`,
        detail.lowMs != null ? `normal ${detail.lowMs}–${detail.highMs} ms` : `${detail.baselineReadings} of 14 baseline readings`,
      ];
    } else subs = ['No HRV scores yet'];
    return gaugeCard({
      ...opts, label: 'HRV status', infoKey: 'hrvStatus', value: state ? 1 : null, max: 1,
      text: state && `${state.mark} ${state.label}`, cls: state && 'ring-' + state.cat, subs,
    });
  }

  // ---------- sleep stages ----------
  // Stacked bottom to top in this order; the patterns tell them apart without colour.
  const STAGES = [
    { type: 'DEEP', name: 'Deep', cls: 'c-deep' },
    { type: 'LIGHT', name: 'Light', cls: 'c-light', pattern: 'dots' },
    { type: 'REM', name: 'REM', cls: 'c-rem', pattern: 'diagonal' },
    { type: 'AWAKE', name: 'Awake', cls: 'c-awake', pattern: 'lines' },
  ];

  // A proportional bar of the stages with minutes and shares listed under it.
  function stageSummary(stages = {}) {
    const total = STAGES.reduce((sum, s) => sum + (stages[s.type] || 0), 0);
    if (!total) return h('p', { class: 'sub', text: 'No sleep stages were reported.' });
    const bar = h('div', { class: 'stage-bar', 'aria-hidden': 'true' }, STAGES.map((s) => {
      const seg = h('div', { class: 'stage-seg ' + s.type });
      seg.style.width = `${((stages[s.type] || 0) / total) * 100}%`;
      return seg;
    }));
    const rows = STAGES.map((s) => {
      const mins = stages[s.type] || 0;
      const mark = svg('svg', { width: 14, height: 14, 'aria-hidden': 'true' }, filled({ width: 14, height: 14, rx: 3 }, s.cls, s.pattern));
      return h('li', {}, [mark, h('span', { class: 'stage-name', text: s.name }),
        h('span', { class: 'sub', text: `${Math.round((mins / total) * 100)}%` }),
        h('span', { class: 'stage-min', text: fmtDuration(mins) })]);
    });
    return h('div', {}, [bar, h('ul', { class: 'stage-list' }, rows)]);
  }

  const api = {
    STAGES, stageSummary,
    fmtDate, fmtDateYear, fmtClock, fmtDuration, fmtNum, paceText, titleCase, relativeTime,
    niceTicks, tickLabels, binBars, backfillMark, latestOnly, datesBetween, calendarSeries, labelIndexes, runs, sleepSegments, pageInfo,
    backfillText, trackerText, noticeText, vitalsNotice,
    TABS, tabFromHash, sectionFromHash, registerTab, getTab, ok,
    millivolts, hourBins, activeMinutes, shiftDate, localToday, pickableDate, noDataForDay, settingRows, inputRows,
    h, svg, section, card, emptyState, emptyCard, stat, stats, table, dataTable,
    responsive, legend, lineChart, barChart, sparkline,
    HRV_STATES, missingText, needsSettings, infoButton, gaugeCard, hrvCard,
  };
  if (typeof module !== 'undefined') module.exports = api;
  else window.UI = api;
})();
