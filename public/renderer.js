// ---------- DOM helpers ----------
const $ = (id) => document.getElementById(id);

// Log uncaught errors to the browser console.
window.addEventListener('error', (e) => console.error('[renderer error]', e.message));
window.addEventListener('unhandledrejection', (e) => console.error('[renderer rejection]', e.reason && e.reason.message || e.reason));

function h(tag, opts = {}, children = []) {
  const el = document.createElement(tag);
  if (opts.class) el.className = opts.class;
  if (opts.text != null) el.textContent = opts.text;
  if (opts.title) el.title = opts.title;
  for (const c of children) if (c) el.appendChild(c);
  return el;
}

// ---------- formatters ----------
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function fmtClock(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
function fmtDuration(min) {
  if (min == null) return '—';
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}
function titleCase(s) {
  if (!s) return '';
  return s.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}
function isoMs(iso) {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}
function normalizeSleepTimeline(s) {
  if (Array.isArray(s?.stageTimeline) && s.stageTimeline.length) {
    const startMs = isoMs(s.start);
    const endMs = isoMs(s.end);
    const fallbackTotal = s.durationMin || 0;
    let cursorMin = 0;
    const out = [];
    for (const seg of s.stageTimeline) {
      const mins = Number(seg.minutes || 0);
      if (!seg.type || mins <= 0) continue;
      let startMin = cursorMin;
      let endMin = cursorMin + mins;
      const segStartMs = isoMs(seg.start);
      const segEndMs = isoMs(seg.end);
      if (startMs != null && segStartMs != null) startMin = (segStartMs - startMs) / 60000;
      if (startMs != null && segEndMs != null) endMin = (segEndMs - startMs) / 60000;
      if (endMin <= startMin) endMin = startMin + mins;
      cursorMin = endMin;
      out.push({ type: seg.type, startMin: Math.max(0, startMin), endMin: Math.max(0, endMin) });
    }
    out.sort((a, b) => a.startMin - b.startMin);
    const totalMin = s.durationMin || (startMs != null && endMs != null ? Math.max(1, Math.round((endMs - startMs) / 60000)) : fallbackTotal);
    return out.filter((seg) => seg.endMin > seg.startMin && seg.startMin < totalMin)
      .map((seg) => ({ ...seg, endMin: Math.min(seg.endMin, totalMin) }));
  }
  // Fallback: synthesize an estimated timeline from aggregate stage totals.
  // Uses a typical sleep cycle pattern: LIGHT → DEEP → LIGHT → REM, repeated.
  const stages = s?.stages;
  if (!stages) return [];
  const totalMin = s.durationMin || 0;
  if (totalMin <= 0) return [];
  const remain = { LIGHT: stages.LIGHT || 0, DEEP: stages.DEEP || 0, REM: stages.REM || 0, AWAKE: stages.AWAKE || 0 };
  const cyclePattern = ['LIGHT', 'DEEP', 'LIGHT', 'REM', 'AWAKE'];
  const out = [];
  let cursor = 0;
  const numCycles = 5;
  for (let c = 0; c < numCycles && cursor < totalMin; c++) {
    for (const stage of cyclePattern) {
      if (cursor >= totalMin) break;
      const budgetPerCycle = Math.ceil((stages[stage] || 0) / numCycles);
      const mins = Math.min(remain[stage], Math.max(budgetPerCycle, 1));
      if (mins <= 0) continue;
      remain[stage] -= mins;
      out.push({ type: stage, startMin: cursor, endMin: cursor + mins });
      cursor += mins;
    }
  }
  // Distribute any leftover minutes
  for (const stage of ['LIGHT', 'DEEP', 'REM', 'AWAKE']) {
    if (remain[stage] > 0 && cursor < totalMin) {
      out.push({ type: stage, startMin: cursor, endMin: cursor + remain[stage] });
      cursor += remain[stage];
      remain[stage] = 0;
    }
  }
  return out;
}
function renderSleepTimeline(s) {
  const timeline = normalizeSleepTimeline(s);
  if (!timeline.length) return null;
  const totalMin = Math.max(1, s.durationMin || Math.ceil(timeline[timeline.length - 1].endMin));
  const stageY = { AWAKE: 20, LIGHT: 48, REM: 76, DEEP: 104 };
  const stageNames = { AWAKE: 'Awake', LIGHT: 'Light', REM: 'REM', DEEP: 'Deep' };
  const stageFill = { AWAKE: '#8a93a633', LIGHT: '#5c7cfa2a', REM: '#9775fa2a', DEEP: '#3b5bdb2a' };
  const chartW = 1000;
  const chartH = 122;
  const startMs = isoMs(s.start);

  const wrap = h('div', { class: 'sleep-graph' });
  wrap.appendChild(h('div', { class: 'sleep-graph-title', text: 'Sleep Timeline' }));
  const body = h('div', { class: 'sleep-graph-body' });
  const yAxis = h('div', { class: 'sleep-graph-y' }, [
    h('span', { text: 'Awake' }),
    h('span', { text: 'Light' }),
    h('span', { text: 'REM' }),
    h('span', { text: 'Deep' }),
  ]);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${chartW} ${chartH}`);
  svg.setAttribute('class', 'sleep-graph-svg');

  [20, 48, 76, 104].forEach((y) => {
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', '0');
    line.setAttribute('x2', String(chartW));
    line.setAttribute('y1', String(y));
    line.setAttribute('y2', String(y));
    line.setAttribute('class', 'sleep-graph-grid');
    svg.appendChild(line);
  });

  // Hour tick marks on x-axis
  if (startMs != null) {
    const startDate = new Date(startMs);
    const firstHourMs = new Date(startDate).setMinutes(0, 0, 0) + 3600000;
    for (let ms = firstHourMs; ms < startMs + totalMin * 60000; ms += 3600000) {
      const minOffset = (ms - startMs) / 60000;
      const x = (minOffset / totalMin) * chartW;
      const tick = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      tick.setAttribute('x1', String(x));
      tick.setAttribute('x2', String(x));
      tick.setAttribute('y1', '0');
      tick.setAttribute('y2', String(chartH));
      tick.setAttribute('class', 'sleep-graph-hour-tick');
      svg.appendChild(tick);
    }
  }

  for (const seg of timeline) {
    const x = (seg.startMin / totalMin) * chartW;
    const w = Math.max(1, ((seg.endMin - seg.startMin) / totalMin) * chartW);
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', String(x));
    rect.setAttribute('y', '0');
    rect.setAttribute('width', String(w));
    rect.setAttribute('height', String(chartH));
    rect.setAttribute('fill', stageFill[seg.type] || '#ffffff1a');
    svg.appendChild(rect);
  }

  let pathD = '';
  let prevYPos = null;
  timeline.forEach((seg, i) => {
    const x1 = (seg.startMin / totalMin) * chartW;
    const x2 = (seg.endMin / totalMin) * chartW;
    const y = stageY[seg.type] || 48;
    if (i === 0) {
      pathD += `M ${x1} ${y} L ${x2} ${y}`;
    } else {
      pathD += ` L ${x1} ${prevYPos} L ${x1} ${y} L ${x2} ${y}`;
    }
    prevYPos = y;
  });

  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', pathD);
  p.setAttribute('class', 'sleep-graph-line');
  svg.appendChild(p);

  // Crosshair line (hidden by default, shown on hover)
  const crosshair = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  crosshair.setAttribute('x1', '0');
  crosshair.setAttribute('x2', '0');
  crosshair.setAttribute('y1', '0');
  crosshair.setAttribute('y2', String(chartH));
  crosshair.setAttribute('class', 'sleep-graph-crosshair');
  svg.appendChild(crosshair);

  // Tooltip element
  const tooltip = h('div', { class: 'sleep-graph-tooltip' });
  tooltip.hidden = true;

  // Hover interaction
  const svgContainer = h('div', { class: 'sleep-graph-svg-wrap' });
  svgContainer.appendChild(svg);
  svgContainer.appendChild(tooltip);

  svgContainer.addEventListener('mousemove', (e) => {
    const rect = svg.getBoundingClientRect();
    const xPct = (e.clientX - rect.left) / rect.width;
    const minOffset = xPct * totalMin;
    const xSvg = xPct * chartW;

    crosshair.setAttribute('x1', String(xSvg));
    crosshair.setAttribute('x2', String(xSvg));
    crosshair.style.display = '';

    // Compute the exact time
    let timeStr = '';
    if (startMs != null) {
      const pointMs = startMs + minOffset * 60000;
      timeStr = new Date(pointMs).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    } else {
      const hrs = Math.floor(minOffset / 60);
      const mins = Math.round(minOffset % 60);
      timeStr = `+${hrs}h ${mins}m`;
    }

    // Find which stage the cursor is in
    let stage = '';
    for (const seg of timeline) {
      if (minOffset >= seg.startMin && minOffset < seg.endMin) {
        stage = stageNames[seg.type] || seg.type;
        break;
      }
    }

    tooltip.textContent = stage ? `${timeStr} · ${stage}` : timeStr;
    tooltip.hidden = false;
    // Position tooltip near cursor
    const tooltipX = Math.min(Math.max(e.clientX - rect.left, 0), rect.width);
    tooltip.style.left = tooltipX + 'px';
  });

  svgContainer.addEventListener('mouseleave', () => {
    crosshair.style.display = 'none';
    tooltip.hidden = true;
  });

  body.appendChild(yAxis);
  body.appendChild(svgContainer);
  wrap.appendChild(body);

  // X-axis with hour labels
  const xAxis = h('div', { class: 'sleep-graph-x' });
  if (startMs != null) {
    const startDate = new Date(startMs);
    const endMs = startMs + totalMin * 60000;
    const firstHourMs = new Date(startDate).setMinutes(0, 0, 0) + 3600000;
    // Start label
    xAxis.appendChild(h('span', { class: 'sleep-graph-x-label', text: fmtClock(s.start) }));
    xAxis.style.position = 'relative';
    for (let ms = firstHourMs; ms < endMs; ms += 3600000) {
      const pct = ((ms - startMs) / (totalMin * 60000)) * 100;
      const lbl = h('span', { class: 'sleep-graph-x-label sleep-graph-x-hour', text: new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) });
      lbl.style.left = pct + '%';
      xAxis.appendChild(lbl);
    }
    // End label
    const endLbl = h('span', { class: 'sleep-graph-x-label sleep-graph-x-end', text: fmtClock(s.end) });
    xAxis.appendChild(endLbl);
  } else {
    xAxis.appendChild(h('span', { text: fmtClock(s.start) }));
    xAxis.appendChild(h('span', { text: fmtClock(s.end) }));
  }
  wrap.appendChild(xAxis);
  return wrap;
}

// ---------- sparkline ----------
function sparkline(series, valueKey, variant) {
  const wrap = h('div', { class: 'spark' + (variant ? ' ' + variant : '') });
  const vals = series.map((s) => (typeof s === 'number' ? s : s[valueKey])).filter((v) => v != null);
  if (!vals.length) return wrap;
  const max = Math.max(...vals), min = Math.min(...vals);
  const range = max - min || 1;
  // oldest -> newest (left -> right); series is newest-first, so reverse
  [...series].reverse().forEach((s) => {
    const v = typeof s === 'number' ? s : s[valueKey];
    const bar = h('div', { class: 'bar', title: v != null ? String(v) : '' });
    const pct = v == null ? 0 : 12 + ((v - min) / range) * 88; // 12–100%
    bar.style.height = pct + '%';
    wrap.appendChild(bar);
  });
  return wrap;
}

// ---------- card builders ----------
function metricCard({ label, icon, value, unit, sub, series, valueKey = 'value', variant, error }) {
  const card = h('div', { class: 'card' });
  card.appendChild(h('div', { class: 'label' }, [h('span', { text: icon }), h('span', { text: label })]));
  if (error) {
    card.appendChild(h('div', { class: 'err', text: '⚠ ' + error }));
    return card;
  }
  const valEl = h('div', { class: 'value', text: value == null ? '—' : String(value) });
  if (unit && value != null) valEl.appendChild(h('span', { class: 'unit', text: unit }));
  card.appendChild(valEl);
  if (sub) card.appendChild(h('div', { class: 'sub', text: sub }));
  if (series && series.length) card.appendChild(sparkline(series, valueKey, variant));
  return card;
}

function renderRecovery(rec) {
  const grid = $('recovery-grid');
  grid.replaceChildren();
  const defs = [
    ['Resting HR', '💗', rec.restingHeartRate, ''],
    ['HRV', '📊', rec.hrv, 'load'],
    ['SpO₂', '🫁', rec.spo2, ''],
    ['Respiratory Rate', '😮‍💨', rec.respiratoryRate, 'sleep'],
  ];
  for (const [label, icon, m, variant] of defs) {
    if (!m || m.error) { grid.appendChild(metricCard({ label, icon, error: m?.error || 'no data' })); continue; }
    const latest = m.latest;
    grid.appendChild(metricCard({
      label, icon,
      value: latest ? round(latest.value) : null,
      unit: m.unit,
      sub: latest ? `${fmtDate(latest.date)}${latest.device ? ' · ' + latest.device : ''}` : 'no data',
      series: m.series, variant,
    }));
  }
}

function renderActivity(act) {
  const grid = $('activity-grid');
  grid.replaceChildren();

  // Steps
  pushSeriesCard(grid, 'Steps', '👟', act.steps, 'load');
  // Active energy
  pushSeriesCard(grid, 'Active Energy', '🔥', act.activeEnergy, '');

  // Heart rate (avg/min/max)
  const hr = act.heartRate;
  if (!hr || hr.error) {
    grid.appendChild(metricCard({ label: 'Heart Rate', icon: '❤️', error: hr?.error || 'no data' }));
  } else {
    const l = hr.latest;
    grid.appendChild(metricCard({
      label: 'Heart Rate', icon: '❤️',
      value: l ? l.avg : null, unit: 'bpm avg',
      sub: l ? `min ${l.min} · max ${l.max} · ${fmtDate(l.date)}` : 'no data',
      series: hr.series, valueKey: 'avg', variant: 'hr',
    }));
  }

  // Active Zone Minutes
  const azm = act.activeZoneMinutes;
  if (!azm || azm.error) {
    grid.appendChild(metricCard({ label: 'Active Zone Min', icon: '🏃', error: azm?.error || 'no data' }));
  } else {
    const l = azm.latest;
    grid.appendChild(metricCard({
      label: 'Active Zone Min', icon: '🏃',
      value: l ? l.total : null, unit: 'min',
      sub: l ? `fat ${l.fat} · cardio ${l.cardio} · peak ${l.peak}` : 'no data',
      series: azm.series, valueKey: 'total', variant: 'load',
    }));
  }
}

function pushSeriesCard(grid, label, icon, m, variant) {
  if (!m || m.error) { grid.appendChild(metricCard({ label, icon, error: m?.error || 'no data' })); return; }
  const l = m.latest;
  grid.appendChild(metricCard({
    label, icon,
    value: l ? l.value.toLocaleString() : null, unit: m.unit,
    sub: l ? fmtDate(l.date) : 'no data',
    series: m.series, variant,
  }));
}

function renderSleep(sleep) {
  const grid = $('sleep-grid');
  grid.replaceChildren();
  if (!sleep || sleep.error || !sleep.latest) {
    grid.appendChild(metricCard({ label: 'Sleep', icon: '😴', error: sleep?.error || 'no recent sleep' }));
    return;
  }
  const s = sleep.latest;
  const card = h('div', { class: 'card sleep-card' });
  card.appendChild(h('div', { class: 'label' }, [h('span', { text: '😴' }), h('span', { text: 'Last Sleep' })]));
  const valEl = h('div', { class: 'value', text: fmtDuration(s.durationMin || s.asleepMin) });
  valEl.appendChild(h('span', { class: 'unit', text: 'total' }));
  card.appendChild(valEl);
  card.appendChild(h('div', { class: 'sub', text: `${fmtClock(s.start)} – ${fmtClock(s.end)} · asleep ${fmtDuration(s.asleepMin)} · in bed ${fmtDuration(s.durationMin)}${s.device ? ' · ' + s.device : ''}` }));
  const timeline = renderSleepTimeline(s);
  if (timeline) card.appendChild(timeline);

  // stage bar
  const order = ['AWAKE', 'LIGHT', 'DEEP', 'REM'];
  const total = order.reduce((a, k) => a + (s.stages[k] || 0), 0) || 1;
  const bar = h('div', { class: 'stage-bar' });
  for (const k of order) {
    const mins = s.stages[k] || 0;
    if (!mins) continue;
    const seg = h('div', { class: 'stage-seg ' + k, title: `${k} ${fmtDuration(mins)}` });
    seg.style.width = (mins / total) * 100 + '%';
    bar.appendChild(seg);
  }
  card.appendChild(bar);

  const legend = h('div', { class: 'stage-legend sleep-stage-details' });
  const stageLabels = {
    AWAKE: 'Awake',
    LIGHT: 'Light',
    DEEP: 'SWS (Deep)',
    REM: 'REM',
  };
  for (const k of order) {
    const mins = s.stages[k] || 0;
    const pct = Math.round((mins / total) * 100);
    const item = h('div', { class: 'sleep-stage-row' }, [
      (() => { const d = h('span', { class: 'dot stage-seg ' + k }); return d; })(),
      h('span', { class: 'sleep-stage-name', text: stageLabels[k] || titleCase(k) }),
      h('span', { class: 'sleep-stage-pct', text: `${pct}%` }),
      h('span', { class: 'sleep-stage-min', text: fmtDuration(mins) }),
    ]);
    legend.appendChild(item);
  }
  card.appendChild(legend);
  grid.appendChild(card);
}

function renderWorkouts(ex) {
  const grid = $('workouts-grid');
  grid.replaceChildren();
  const card = h('div', { class: 'card list-card' });
  card.appendChild(h('div', { class: 'label' }, [h('span', { text: '🚴' }), h('span', { text: 'Recent Workouts' })]));
  if (!ex || ex.error) { card.appendChild(h('div', { class: 'err', text: '⚠ ' + (ex?.error || 'no data') })); grid.appendChild(card); return; }
  if (!ex.workouts.length) { card.appendChild(h('div', { class: 'empty', text: 'No workouts found in range.' })); grid.appendChild(card); return; }

  const table = h('table');
  const thead = h('tr', {}, ['Type', 'Date', 'Time', 'Duration', 'Calories', 'Avg HR'].map((t) => h('th', { text: t })));
  table.appendChild(h('thead', {}, [thead]));
  const tbody = h('tbody');
  for (const w of ex.workouts.slice(0, 8)) {
    tbody.appendChild(h('tr', {}, [
      h('td', { text: w.displayName || titleCase(w.type) }),
      h('td', { text: fmtDate(w.start) }),
      h('td', { text: fmtClock(w.start) }),
      h('td', { text: fmtDuration(w.durationMin) }),
      h('td', { text: w.calories != null ? w.calories + ' kcal' : '—' }),
      h('td', { text: w.avgHr ? w.avgHr + ' bpm' : '—' }),
    ]));
  }
  table.appendChild(tbody);
  card.appendChild(table);
  grid.appendChild(card);
}

function renderProfile(p) {
  const grid = $('profile-grid');
  grid.replaceChildren();
  const card = h('div', { class: 'card' });
  card.appendChild(h('div', { class: 'label' }, [h('span', { text: '👤' }), h('span', { text: 'Profile' })]));
  if (!p || p.error) { card.appendChild(h('div', { class: 'err', text: '⚠ ' + (p?.error || 'no data') })); grid.appendChild(card); return; }
  const add = (k, v) => { const line = h('div', { class: 'profile-line' }); line.appendChild(h('b', { text: k + ': ' })); line.appendChild(document.createTextNode(v)); card.appendChild(line); };
  if (p.age != null) add('Age', String(p.age));
  if (p.memberSince) add('Member since', fmtDate(p.memberSince) + ', ' + p.memberSince.slice(0, 4));
  if (p.walkingStrideMm) add('Walking stride', (p.walkingStrideMm / 10).toFixed(1) + ' cm');
  if (p.runningStrideMm) add('Running stride', (p.runningStrideMm / 10).toFixed(1) + ' cm');
  grid.appendChild(card);
}

function round(v) { return typeof v === 'number' ? Math.round(v * 10) / 10 : v; }

// ---------- score gauges ----------
const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function getCss(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
}
const CAT_VAR = { low: '--recovery-low', moderate: '--recovery-mid', high: '--recovery-high' };
const HRV_TEXT = {
  below: { label: 'below', cat: 'low', advice: 'Go easier' },
  within: { label: 'within', cat: 'high', advice: 'Train as planned' },
  above: { label: 'above', cat: 'moderate', advice: '' },
};
// What each missing input is called, and whether Settings can supply it.
const MISSING = {
  sex: ['sex', true], waist: ['waist size', true], activity: ['activity answers', true],
  age: ['age from your Google profile', false], restingHr: ['resting heart rate', false],
  maxHr: ['max heart rate or profile age', true], heartRate: ['heart rate samples for this day', false],
};
const missingText = (keys) => 'Needs ' + keys.map((k) => MISSING[k]?.[0] || k).join(', ');

function labelRow(label, infoKey) {
  const row = h('div', { class: 'label' }, [h('span', { text: label })]);
  const info = h('button', { class: 'info-btn', title: `About ${label}`, text: 'ⓘ' });
  info.addEventListener('click', (e) => { e.stopPropagation(); openScoreInfo(infoKey); });
  row.appendChild(info);
  return row;
}

// A ring filled to value/max with `text` in the middle; "n/a" without a value.
function gaugeCard({ label, infoKey, value, max, text, unit, category, color, subs = [], needsSettings }) {
  const card = h('div', { class: 'gauge-card' });
  card.appendChild(labelRow(label, infoKey));

  const ring = h('div', { class: 'gauge-ring' });
  const size = 132, stroke = 12, r = (size - stroke) / 2, cx = size / 2;
  const circ = 2 * Math.PI * r;
  const svg = svgEl('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}` });
  svg.appendChild(svgEl('circle', { cx, cy: cx, r, fill: 'none', stroke: getCss('--track'), 'stroke-width': stroke }));
  ring.appendChild(svg);
  const center = h('div', { class: 'gauge-center' });

  if (value != null) {
    const frac = Math.max(0, Math.min(1, value / max));
    svg.appendChild(svgEl('circle', {
      cx, cy: cx, r, fill: 'none', stroke: color || getCss(CAT_VAR[category] || '--accent'),
      'stroke-width': stroke, 'stroke-linecap': 'round', 'stroke-dasharray': circ.toFixed(2),
      'stroke-dashoffset': (circ * (1 - frac)).toFixed(2),
    }));
    const num = h('div', { class: text ? 'num word' : 'num', text: text || String(value) });
    if (unit) num.appendChild(h('span', { class: 'u', text: ' ' + unit }));
    center.appendChild(num);
    if (category) center.appendChild(h('div', { class: 'cat cat-' + category, text: category }));
  } else {
    card.classList.add('empty-gauge');
    center.appendChild(h('div', { class: 'num', text: 'n/a' }));
  }
  ring.appendChild(center);
  card.appendChild(ring);
  for (const sub of subs) if (sub) card.appendChild(h('div', { class: 'gsub', text: sub }));
  if (needsSettings) {
    const button = h('button', { class: 'btn-ghost gauge-action', text: 'Open settings' });
    button.addEventListener('click', openSettings);
    card.appendChild(button);
  }
  return card;
}

const hasSettingsGap = (keys) => keys.some((k) => MISSING[k]?.[1]);

function hrvCard(d) {
  const state = d && HRV_TEXT[d.status];
  let subs;
  if (state) {
    subs = [state.advice, `7-day mean ${d.mean7Ms} ms`, `normal ${d.lowMs}–${d.highMs} ms`];
  } else if (d) {
    subs = [
      d.mean7Ms != null ? `7-day mean ${d.mean7Ms} ms` : `${d.readings} of 4 readings in the last 7 days`,
      d.lowMs != null ? `normal ${d.lowMs}–${d.highMs} ms` : `${d.baselineReadings} of 14 baseline readings`,
    ];
  } else subs = ['No HRV scores yet'];
  return gaugeCard({
    label: 'HRV status', infoKey: 'hrvStatus', value: state ? 1 : null, max: 1,
    text: state?.label, color: state && getCss(CAT_VAR[state.cat]), subs,
  });
}

function renderScores(scores, profile) {
  const t = scores && scores.today;
  const detail = (t && t.detail) || {};
  lastScoreDetail = detail; // for the info modal
  const age = Number(profile && profile.age);
  lastProfileAge = Number.isFinite(age) && age > 0 ? age : null;
  $('scores-title').textContent = scores?.date ? `Scores · ${fmtDate(scores.date)}` : 'Scores';

  // Rows saved by an older version have none of these fields.
  const { recovery, sleep, load, fitnessAge: fit, hrvStatus: hrv } = detail;
  const loadMissing = load?.missing || [];
  const fitMissing = fit?.missing || [];

  $('scores-grid').replaceChildren(
    hrvCard(hrv),
    gaugeCard({
      label: 'Recovery', infoKey: 'recovery', value: t?.recovery ?? null, max: 100, category: recovery?.category,
      subs: [t?.recovery == null ? 'Needs a few days of HRV, resting HR or sleep history' : null, 'app estimate'],
    }),
    gaugeCard({
      label: 'Sleep', infoKey: 'sleep', value: t?.sleep ?? null, max: 100, color: getCss('--sleep'),
      subs: [t?.sleep == null ? 'No sleep data for this day' : `${fmtDuration(sleep?.asleepMin)} asleep`],
    }),
    gaugeCard({
      label: 'Load', infoKey: 'load', value: t?.load ?? null, max: 21, color: getCss('--load'),
      subs: [t?.load != null ? `of 21 · TRIMP ${t.trimp}`
        : loadMissing.length ? missingText(loadMissing) : 'No load yet'],
      needsSettings: t?.load == null && hasSettingsGap(loadMissing),
    }),
    gaugeCard({
      label: 'Fitness age', infoKey: 'fitnessAge', value: t?.fitnessAge ?? null, max: 75, unit: 'yr',
      color: getCss('--recovery-high'),
      subs: t?.fitnessAge != null
        ? [fit?.range ? `estimate · range ${fit.range.low}–${fit.range.high}` : 'estimate',
          lastProfileAge != null ? `your age ${lastProfileAge}` : null]
        : [fitMissing.length ? missingText(fitMissing) : 'No estimate yet'],
      needsSettings: t?.fitnessAge == null && hasSettingsGap(fitMissing),
    }),
  );
}

// ---------- score info (explanations) ----------
let lastScoreDetail = null;
let lastProfileAge = null;

const shown = (v, unit = '') => (v == null ? '—' : `${v}${unit}`);
const percent = (v) => (v == null ? '—' : Math.round(v * 100) + '%');

// Rows [label, value] of today's inputs for an entry.
function todayInputs(key) {
  const d = lastScoreDetail && lastScoreDetail[key];
  if (!d) return [];
  const rows = [];
  const add = (label, value) => rows.push([label, value]);
  if (d.reason) add('Status', d.reason);
  if (d.missing?.length) add('Status', missingText(d.missing));

  if (key === 'hrvStatus') {
    add('7-day mean', shown(d.mean7Ms, ' ms'));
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
    add('Index', shown(d.value));
    add('Days with data', `${d.daysWithData} of 7`);
  } else if (key === 'load') {
    add('Load', shown(d.value, ' of 21'));
    add('TRIMP', shown(d.trimp));
    add('Minutes of heart rate', String(d.minutes));
    add('Sex', shown(d.sex));
    add('Resting HR', d.restingHr == null ? '—' : `${d.restingHr} bpm (${fmtDate(d.restingHrDate)})`);
    add('Max HR', d.maxHr == null ? '—' : `${d.maxHr} bpm (${d.maxHrSource === 'age' ? 'from age' : 'your setting'})`);
  } else if (key === 'fitnessAge') {
    add('Fitness age', d.value == null ? '—' : `${d.value} (range ${d.range.low}–${d.range.high})`);
    add('Estimated VO₂peak', shown(d.vo2, ' mL/kg/min'));
    add('Age', shown(d.age));
    add('Sex', shown(d.sex));
    add('Waist', shown(d.waistCm, ' cm'));
    add('Activity index', shown(d.pa));
    add('Resting HR (7-day median)', d.restingHr == null ? '—' : `${d.restingHr} bpm from ${d.restingHrDays} days`);
  }
  return rows;
}

function listOf(lines) {
  return h('ul', { class: 'info-list' }, lines.map((line) => h('li', { text: line })));
}

function referenceList(numbers) {
  const wanted = window.INFO_CONTENT.references.filter((r) => numbers.includes(r.n));
  return h('ul', { class: 'info-list references' }, wanted.map((r) => {
    const text = [r.authors, r.title, r.journal, r.year].filter(Boolean).join('. ');
    const item = h('li', { text: `[${r.n}] ${text}${text ? '. ' : ''}${r.note ? r.note + ' ' : ''}` });
    if (r.url) {
      const link = h('a', { text: 'Open' });
      link.href = r.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      item.appendChild(link);
    }
    return item;
  }));
}

function openScoreInfo(key) {
  const info = window.INFO_CONTENT.stats[key];
  if (!info) return;
  const content = $('modal-content');
  content.replaceChildren();
  const add = (...nodes) => nodes.forEach((n) => content.appendChild(n));
  const heading = (text) => h('h3', { text });

  add(h('h2', { text: info.title }), h('div', { class: 'modal-range', text: info.label }));
  add(heading('What it means'), h('p', { text: info.what }));
  add(heading('How it’s calculated'), listOf(info.how));
  add(heading('Inputs'), h('p', { text: info.inputs }));

  const rows = todayInputs(key);
  if (rows.length) {
    add(heading('Inputs for the day shown'), h('ul', { class: 'breakdown' }, rows.map(([label, value]) =>
      h('li', {}, [h('span', { text: label }), h('span', { class: 'bk-val', text: value })]))));
  }
  add(heading('Limits'), listOf(info.limits));
  if (info.refs.length) add(heading('Sources'), referenceList(info.refs));
  // The sleep score builds on the regularity index.
  if (key === 'sleep') {
    const more = h('button', { class: 'btn-ghost gauge-action', text: 'About the Sleep Regularity Index' });
    more.addEventListener('click', () => openScoreInfo('sri'));
    add(more);
  }
  $('info-modal').hidden = false;
}

function closeScoreInfo() { $('info-modal').hidden = true; }

// ---------- settings dialog ----------
// Form field id -> setting. Empty means not set (null).
const SETTING_FIELDS = {
  'set-sex': 'sex', 'set-waist': 'waistCm', 'set-frequency': 'paFrequency', 'set-duration': 'paDuration',
  'set-intensity': 'paIntensity', 'set-maxhr': 'maxHeartRate', 'set-sleep': 'sleepNeedBaseMinutes',
};
let settingsLoaded = false;

async function openSettings() {
  closeScoreInfo();
  settingsLoaded = false;
  $('settings-message').textContent = '';
  $('settings-save').disabled = true;
  $('settings-form').reset();
  $('maxhr-hint').textContent = lastProfileAge == null
    ? 'No age in your profile yet, so there is no age-derived value.'
    : `Leave empty to use the age-derived value: ${Math.round(208 - 0.7 * lastProfileAge)} bpm.`;
  $('settings-modal').hidden = false;
  const res = await window.healthAPI.getSettings();
  if (res.success === false) { $('settings-message').textContent = res.message; return; }
  for (const [id, key] of Object.entries(SETTING_FIELDS)) $(id).value = res[key] ?? '';
  settingsLoaded = true;
  $('settings-save').disabled = false;
}

function closeSettings() { $('settings-modal').hidden = true; }

async function submitSettings(e) {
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
  const res = await window.healthAPI.saveSettings(patch);
  $('settings-save').disabled = false;
  if (res.success === false) { $('settings-message').textContent = res.message; return; }
  closeSettings();
  painted = null; // scores were recomputed
  await poll();
}

// ---------- trends line chart ----------
function fmtNum(v) {
  if (v == null || Number.isNaN(v)) return '—';
  if (Math.abs(v) >= 1000) return Math.round(v).toLocaleString();
  if (Math.abs(v) >= 100) return String(Math.round(v));
  return String(Math.round(v * 10) / 10);
}

function lineChart(points, opts = {}) {
  const W = 720, H = 240, padL = 46, padR = 16, padT = 16, padB = 28;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const wrap = h('div', {});
  const vals = points.map((p) => p.value).filter((v) => typeof v === 'number' && isFinite(v));
  if (vals.length < 2) {
    wrap.appendChild(h('div', { class: 'chart-empty', text: 'Not enough data for this range yet.' }));
    return wrap;
  }
  let min = Math.min(...vals), max = Math.max(...vals);
  if (min === max) { min -= 1; max += 1; }
  const padR2 = (max - min) * 0.1; min -= padR2; max += padR2;
  const n = points.length;
  const x = (i) => padL + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v) => padT + (1 - (v - min) / (max - min)) * plotH;

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}` });

  // horizontal gridlines + y labels
  const ticks = 4;
  for (let t = 0; t <= ticks; t++) {
    const val = min + (max - min) * (t / ticks), yy = y(val);
    svg.appendChild(svgEl('line', { x1: padL, y1: yy.toFixed(1), x2: W - padR, y2: yy.toFixed(1), class: 'chart-grid' }));
    const lbl = svgEl('text', { x: padL - 6, y: (yy + 3).toFixed(1), 'text-anchor': 'end', class: 'chart-label' });
    lbl.textContent = fmtNum(val);
    svg.appendChild(lbl);
  }

  // baseline (mean) dashed line
  if (opts.baseline != null && opts.baseline >= min && opts.baseline <= max) {
    const by = y(opts.baseline);
    svg.appendChild(svgEl('line', { x1: padL, y1: by.toFixed(1), x2: W - padR, y2: by.toFixed(1), class: 'chart-baseline' }));
  }

  // x date labels (first / mid / last)
  for (const i of [0, Math.floor((n - 1) / 2), n - 1]) {
    const t = svgEl('text', { x: x(i).toFixed(1), y: H - 8, 'text-anchor': 'middle', class: 'chart-label' });
    t.textContent = fmtDate(points[i].date);
    svg.appendChild(t);
  }

  // line path (skip null gaps)
  const color = opts.color || getCss('--accent');
  let d = '', started = false;
  points.forEach((p, i) => {
    if (typeof p.value === 'number' && isFinite(p.value)) {
      d += (started ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.value).toFixed(1) + ' ';
      started = true;
    } else started = false;
  });
  const path = svgEl('path', { d: d.trim(), class: 'chart-line' });
  path.setAttribute('stroke', color);
  svg.appendChild(path);

  // dots with tooltips
  points.forEach((p, i) => {
    if (typeof p.value === 'number' && isFinite(p.value)) {
      const c = svgEl('circle', { cx: x(i).toFixed(1), cy: y(p.value).toFixed(1), r: 2.6, class: 'chart-dot' });
      c.setAttribute('fill', color);
      const ttl = svgEl('title', {});
      ttl.textContent = `${p.date}: ${fmtNum(p.value)}${opts.unit ? ' ' + opts.unit : ''}`;
      c.appendChild(ttl);
      svg.appendChild(c);
    }
  });

  wrap.appendChild(svg);
  return wrap;
}

const SCORE_KEYS = ['recovery', 'sleep', 'load', 'trimp', 'sri', 'fitnessAge', 'vo2'];
const SCORE_UNITS = { fitnessAge: 'yr', vo2: 'mL/kg/min' };
const METRIC_UNITS = {
  hrv: 'ms', spo2: '%', restingHr: 'bpm', hrAvg: 'bpm', respiratoryRate: '/min',
  steps: '', activeEnergyKcal: 'kcal', azmTotal: 'min', sleepAsleepMin: 'min',
};

function statBox(label, val, unit) {
  const b = h('div', {});
  b.appendChild(h('b', { text: val + (unit ? ' ' + unit : '') }));
  b.appendChild(document.createTextNode(label));
  return b;
}

async function renderTrends() {
  const metric = $('trend-metric').value;
  const days = Number($('trend-range').value);
  const card = $('trend-chart');
  const res = await window.healthAPI.getTrends({ days });
  card.replaceChildren();
  if (!res.success) { card.appendChild(h('div', { class: 'chart-empty', text: 'Failed: ' + res.message })); return; }

  const { metrics, scores } = res.data;
  let points, unit, color, baseline = null;
  if (SCORE_KEYS.includes(metric)) {
    points = scores.map((s) => ({ date: s.date, value: s[metric] != null ? s[metric] : null }));
    unit = SCORE_UNITS[metric] || '';
    color = metric === 'load' || metric === 'trimp' ? getCss('--load') : getCss('--accent');
    if (metric === 'fitnessAge' && lastProfileAge != null) baseline = lastProfileAge;
  } else {
    points = metrics.map((m) => ({ date: m.date, value: m[metric] != null ? m[metric] : null }));
    unit = METRIC_UNITS[metric] || '';
    color = getCss('--accent');
    const v = points.map((p) => p.value).filter((x) => typeof x === 'number' && isFinite(x));
    if (v.length) baseline = v.reduce((a, b) => a + b, 0) / v.length;
  }

  const vals = points.map((p) => p.value).filter((x) => typeof x === 'number' && isFinite(x));
  if (vals.length) {
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const last = [...points].reverse().find((p) => typeof p.value === 'number' && isFinite(p.value));
    const summary = h('div', { class: 'chart-summary' });
    summary.appendChild(statBox('Latest', fmtNum(last.value), unit));
    summary.appendChild(statBox('Average', fmtNum(avg), unit));
    summary.appendChild(statBox('Range', `${fmtNum(Math.min(...vals))}–${fmtNum(Math.max(...vals))}`, unit));
    card.appendChild(summary);
  }
  card.appendChild(lineChart(points, { unit, color, baseline }));
}

// ---------- state / wiring ----------
const loginBtn = $('login-btn'), logoutBtn = $('logout-btn'), refreshBtn = $('refresh-btn');
const daysSelect = $('days-select');
const updatedEl = $('updated');

let status = null;        // last /api/status reply
let painted = null;       // lastSyncAt of the data on screen; null if none
let paintRequest = 0;     // only the newest paint may render
let syncing = false;      // a "Refresh now" click is in flight
let refreshFailed = null; // its error message
let pollTimer = null;

function relativeTime(iso) {
  if (!iso) return 'never';
  const secs = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (secs < 45) return 'just now';
  if (secs < 90) return '1 min ago';
  if (secs < 3600) return `${Math.round(secs / 60)} min ago`;
  if (secs < 5400) return '1 hour ago';
  if (secs < 86400) return `${Math.round(secs / 3600)} hours ago`;
  return `${Math.round(secs / 86400)} days ago`;
}

function setUpdating(on, text) {
  updatedEl.hidden = false;
  updatedEl.replaceChildren();
  updatedEl.classList.toggle('refreshing', on);
  if (on) updatedEl.appendChild(h('span', { class: 'spin' }));
  updatedEl.appendChild(document.createTextNode(text));
}

function bannerMessages() {
  const messages = [];
  if (!status.hasCredentials) messages.push('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, then restart');
  if (status.needsReconnect) messages.push('Google connection expired. Reconnect.');
  if (status.connected && !status.needsReconnect) {
    const error = status.lastError || refreshFailed;
    if (error) messages.push('Update failed: ' + error);
    if (status.failed.length) messages.push('Some data could not be updated: ' + status.failed.join(', '));
  }
  return messages;
}

// First sync still to come, or a run in progress.
function isUpdating() {
  if (syncing || status.running) return true;
  return status.connected && !status.needsReconnect && !status.lastSyncAt && !status.lastError;
}

function renderStatus() {
  const { connected, needsReconnect, lastSyncAt } = status;
  const live = connected && !needsReconnect;
  $('status-dot').className = 'status-dot' + (live ? ' connected' : '');
  $('status-text').textContent = live ? 'Connected' : needsReconnect ? 'Reconnect needed' : 'Not connected';
  loginBtn.hidden = live;
  logoutBtn.hidden = !connected;
  refreshBtn.disabled = !live || isUpdating();
  refreshBtn.textContent = syncing ? 'Syncing…' : 'Refresh now';

  const showData = connected && painted !== null;
  $('dashboard').hidden = !showData;
  $('notice').hidden = showData;
  $('notice-text').textContent = connected
    ? 'No data to show yet.'
    : 'Connect your Google account to load your Fitbit health data.';
  $('banners').replaceChildren(...bannerMessages().map((text) => h('div', { class: 'banner', text })));

  if (!connected) updatedEl.hidden = true;
  else if (isUpdating()) setUpdating(true, 'Updating…');
  else setUpdating(false, 'Updated ' + relativeTime(lastSyncAt));
}

// Render a full insights payload (from cache or live) into the dashboard.
let lastInsights = null;
function renderAll(data) {
  lastInsights = data;
  const d = data.dashboard;
  renderScores(data.scores, d.profile);
  renderRecovery(d.recovery);
  renderActivity(d.activity);
  renderSleep(d.sleep);
  renderWorkouts(d.exercise);
  renderProfile(d.profile);
}

// Draw the stored data. Never calls Google.
async function paint() {
  const request = ++paintRequest;
  const syncedAt = status?.lastSyncAt;
  const res = await window.healthAPI.getCachedInsights({ days: Number(daysSelect.value) });
  if (request !== paintRequest || !res.success) return;
  if (!res.data) { painted = null; return; }
  $('dashboard').hidden = false; // charts size themselves against a visible page
  renderAll(res.data);
  await renderTrends();
  painted = syncedAt || '';
}

// Read the server status, repaint after a new sync, and schedule the next read.
async function poll() {
  clearTimeout(pollTimer);
  const next = await window.healthAPI.status();
  clearTimeout(pollTimer); // a concurrent poll may have scheduled one
  if (next.success === false) {
    setUpdating(false, 'Cannot reach the server');
    pollTimer = setTimeout(poll, 5000);
    return;
  }
  status = next;
  if (!status.connected) painted = null;
  else if (painted === null || painted !== (status.lastSyncAt || '')) await paint();
  const dialog = $('connect-modal');
  if (status.connected && !status.needsReconnect) dialog.hidden = true;
  renderStatus();
  pollTimer = setTimeout(poll, isUpdating() || !dialog.hidden ? 5000 : 60000);
}

window.addEventListener('DOMContentLoaded', poll);

refreshBtn.addEventListener('click', async () => {
  syncing = true;
  refreshFailed = null;
  renderStatus();
  const res = await window.healthAPI.getInsights({ days: Number(daysSelect.value) });
  syncing = false;
  if (!res.success) refreshFailed = res.message;
  painted = null; // repaint even if the sync time is unchanged
  await poll();
});

// ---------- connect dialog ----------
function closeConnect() { $('connect-modal').hidden = true; }

loginBtn.addEventListener('click', async () => {
  const link = $('connect-link');
  link.removeAttribute('href');
  $('connect-url').value = '';
  $('connect-message').textContent = '';
  $('connect-modal').hidden = false;
  const res = await window.healthAPI.startAuth();
  if (res.success) link.href = res.url;
  else $('connect-message').textContent = res.message;
  poll();
});

$('connect-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await window.healthAPI.completeAuth($('connect-url').value);
  if (!res.success) { $('connect-message').textContent = res.message; return; }
  closeConnect();
  poll();
});

$('connect-close').addEventListener('click', closeConnect);
$('connect-backdrop').addEventListener('click', closeConnect);

logoutBtn.addEventListener('click', async () => {
  await window.healthAPI.logout();
  await poll();
});

daysSelect.addEventListener('change', async () => {
  await paint();
  if (status) renderStatus();
});
$('trend-metric').addEventListener('change', renderTrends);
$('trend-range').addEventListener('change', renderTrends);

// Score info modal interactions
$('modal-close').addEventListener('click', closeScoreInfo);
$('modal-backdrop').addEventListener('click', closeScoreInfo);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeScoreInfo(); closeConnect(); closeSettings(); }
});

$('settings-btn').addEventListener('click', openSettings);
$('settings-close').addEventListener('click', closeSettings);
$('settings-backdrop').addEventListener('click', closeSettings);
$('settings-form').addEventListener('submit', submitSettings);

// ---------- theme (light / dark) ----------
const themeToggle = $('theme-toggle');

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  themeToggle.textContent = theme === 'light' ? '☀️' : '🌙';
  themeToggle.title = theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode';
  try { localStorage.setItem('theme', theme); } catch { /* ignore */ }
}

function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('theme'); } catch { /* ignore */ }
  if (saved !== 'light' && saved !== 'dark') {
    saved = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  applyTheme(saved);
}

themeToggle.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(next);
  // Re-render so SVG strokes baked from theme variables refresh.
  if (lastInsights) { renderAll(lastInsights); renderTrends(); }
});

initTheme();
