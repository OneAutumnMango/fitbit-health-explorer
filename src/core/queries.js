// queries.js — read-only view payloads for the tabs, built from the local store.
// A "last N days" range ends on the newest date that has any stored data, and
// starts no earlier than the data it shows. A view given a `date` earlier than
// that ends there instead and reads nothing later.
const { addDays } = require('./baselines');
const { localDate, dayBounds } = require('./dates');
const formulas = require('./formulas');
const { sleepTiming } = require('./sleep-timing');
const { sleepDays } = require('./scoring');
const { clockMinutes } = require('./clock');
const { periodTrends, weekdayStats, monthsEnding, MONTHS } = require('./long-term');
const { mainSleep } = require('../sync/sync');

const MINUTE = 60000;
const HISTOGRAM_BIN = 5;
const WEAR_GAP = 5 * MINUTE;
const MAX_REGULARITY_DAYS = 28;
const TIMING_DAYS = 28;
const NOTICE_DAYS = 14;

const round1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const iso = (ms) => new Date(ms).toISOString();
const average = (values) => {
  const known = values.filter(Number.isFinite);
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
};
const datesFrom = (from, to) => {
  const dates = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  return dates;
};

// The newest local date with any stored data, or null. `asOf` when it is earlier.
function latestDate(store, timeZone, asOf = null) {
  const instants = [
    ...['hr', 'steps', 'spo2'].map((kind) => store.newestSample(kind)),
    store.getBody().at(-1)?.ts,
  ];
  const newest = [
    ...['daily', 'scores', 'sleep_sessions'].map((table) => store.dateSpan(table).last),
    ...instants.filter(Boolean).map((t) => localDate(t, timeZone)),
  ].filter(Boolean).sort().at(-1) ?? null;
  return asOf && newest && asOf < newest ? asOf : newest;
}

// The dates of the last `days` days that are not before `first`, oldest first.
function rangeDates(store, { days, timeZone, first, date }) {
  const end = latestDate(store, timeZone, date);
  if (!end || !first) return [];
  const start = addDays(end, 1 - days);
  return datesFrom(start > first ? start : first, end);
}

// ---- one day ----
function histogram(minutes) {
  const bins = new Map();
  for (const { avg } of minutes) {
    const bpm = Math.floor(avg / HISTOGRAM_BIN) * HISTOGRAM_BIN;
    bins.set(bpm, (bins.get(bpm) || 0) + 1);
  }
  return [...bins].sort(([a], [b]) => a - b).map(([bpm, n]) => ({ bpm, minutes: n }));
}

// Worn segments [from, to): samples more than WEAR_GAP apart start a new one.
function wearSegments(minutes) {
  const segments = [];
  let last = null;
  for (const { minute } of minutes) {
    const at = Date.parse(minute);
    if (last == null || at - last > WEAR_GAP) segments.push([at, at]);
    segments.at(-1)[1] = at;
    last = at;
  }
  return segments.map(([from, to]) => ({ from, to: to + MINUTE }));
}

function dayView(store, { date, timeZone }) {
  const [start, end] = dayBounds(date, timeZone);
  const hr = store.getHrMinutes(start, end).map(({ minute, avg, min, max }) => ({ minute, avg, min, max }));
  const wear = wearSegments(hr);
  return {
    date,
    timeZone,
    start,
    end,
    hr,
    steps: store.getStepMinutes(start, end),
    spo2: store.getSpo2(start, end),
    histogram: histogram(hr),
    wear: wear.map(({ from, to }) => ({ from: iso(from), to: iso(to) })),
    wearMinutes: wear.reduce((total, { from, to }) => total + (to - from) / MINUTE, 0),
  };
}

// ---- sleep ----
const efficiency = (s) => (s.durationMin && s.asleepMin != null
  ? Math.round((100 * s.asleepMin) / s.durationMin) : null);

// One entry per date. A date with only naps has null main-sleep fields.
function nightsOf(sessions) {
  const byDate = new Map();
  for (const s of sessions) {
    if (!byDate.has(s.date)) byDate.set(s.date, []);
    byDate.get(s.date).push(s);
  }
  return [...byDate].map(([date, list]) => {
    const picked = mainSleep(list);
    const main = picked.nap ? null : picked;
    return {
      date,
      start: main?.start ?? null,
      end: main?.end ?? null,
      durationMin: main?.durationMin ?? null,
      asleepMin: main?.asleepMin ?? null,
      efficiency: main ? efficiency(main) : null,
      stages: main?.stages ?? {},
      toSleepMin: main?.toSleepMin ?? null,
      afterWakeMin: main?.afterWakeMin ?? null,
      naps: list.filter((s) => s.nap).map(({ start, end, durationMin, asleepMin }) => (
        { start, end, durationMin, asleepMin })),
    };
  });
}

function sleepAverages(nights) {
  const main = nights.filter((n) => n.start);
  const staged = main.filter((n) => Object.keys(n.stages).length);
  const rounded = (v) => (v == null ? null : Math.round(v));
  const types = [...new Set(staged.flatMap((n) => Object.keys(n.stages)))];
  return {
    nights: main.length,
    durationMin: rounded(average(main.map((n) => n.durationMin))),
    asleepMin: rounded(average(main.map((n) => n.asleepMin))),
    efficiency: rounded(average(main.map((n) => n.efficiency))),
    stages: Object.fromEntries(types.map((t) => [t, rounded(average(staged.map((n) => n.stages[t] || 0)))])),
  };
}

// [[fromMinute, toMinute)] of the true runs.
function runs(flags) {
  const found = [];
  for (let i = 0; i < flags.length; i++) {
    if (!flags[i]) continue;
    const from = i;
    while (flags[i + 1]) i++;
    found.push([from, i + 1]);
  }
  return found;
}

function regularity(store, { days, timeZone, date }) {
  const dates = rangeDates(store, {
    days: Math.min(days, MAX_REGULARITY_DAYS), timeZone, date, first: store.dateSpan('sleep_sessions').first,
  });
  if (!dates.length) return { days: [], sri: null };
  const end = dates.at(-1);
  // One day either side: their sessions can reach into the first and last window.
  const sessions = store.getSleepSessions(addDays(end, -MAX_REGULARITY_DAYS), addDays(end, 1));
  const windows = sleepDays(sessions, end, timeZone, undefined, dates.length);
  return {
    days: dates.map((date, i) => ({ date, hasData: !!windows[i], asleep: windows[i] ? runs(windows[i]) : [] })),
    // The same 7-day index as the scores, whatever the range shown.
    sri: round1(formulas.sleepRegularity(sleepDays(sessions, end, timeZone))),
  };
}

// Its own windows, whatever the range shown.
function timing(store, end, timeZone) {
  const { workDays, sleepNeedBaseMinutes: needMin } = store.getSettings();
  const sessions = end ? store.getSleepSessions(addDays(end, 1 - TIMING_DAYS), end) : [];
  // With the work days, so that the page can tell why there is no jetlag, and
  // the date the windows end on.
  return { ...sleepTiming(sessions, { date: end, workDays, needMin, timeZone }), workDays, end };
}

function sleepView(store, { days, timeZone, date = null }) {
  const end = latestDate(store, timeZone, date);
  const start = end && addDays(end, 1 - days);
  const sessions = end ? store.getSleepSessions(start, end) : [];
  const nights = nightsOf(sessions);
  const night = nights.filter((n) => n.start).at(-1);
  const metrics = end ? store.getMetricsRange(start, end) : [];
  return {
    // The stages by time of that night, as reported ([] if none were).
    timeline: sessions.find((s) => night && !s.nap && s.start === night.start)?.stageTimeline ?? [],
    nights,
    averages: sleepAverages(nights),
    regularity: regularity(store, { days, timeZone, date }),
    timing: timing(store, end, timeZone),
    spo2Night: night ? store.getSpo2(night.start, night.end) : [],
    skinTemp: metrics
      .filter((r) => r.skinTempC != null)
      .map((r) => ({ date: r.date, value: r.skinTempC, baseline: r.skinTempBaselineC ?? null })),
    respSleep: metrics.filter((r) => r.respSleep).map(({ date, respSleep: { full, deep, light, rem } }) => (
      { date, full, deep, light, rem })),
    hrvNight: night ? store.getHrvSamples(night.start, night.end) : [],
  };
}

// ---- step heatmap ----
function heatmapView(store, { days, timeZone, date }) {
  const oldest = store.oldestSample('steps');
  const dates = rangeDates(store, { days, timeZone, date, first: oldest && localDate(oldest, timeZone) });
  if (!dates.length) return { days: [] };
  const samples = store.getStepMinutes(dayBounds(dates[0], timeZone)[0], dayBounds(dates.at(-1), timeZone)[1]);
  if (!samples.length) return { days: [] };

  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  });
  const byDate = new Map(dates.map((date) => [date, new Array(24).fill(null)]));
  // Zone offsets are multiples of 15 minutes, so one lookup serves each quarter hour.
  let quarter = null;
  let cell = null;
  for (const { minute, steps } of samples) {
    const at = Math.floor(Date.parse(minute) / (15 * MINUTE));
    if (at !== quarter) {
      quarter = at;
      const parts = Object.fromEntries(format.formatToParts(at * 15 * MINUTE).map((p) => [p.type, p.value]));
      cell = { hours: byDate.get(`${parts.year}-${parts.month}-${parts.day}`), hour: Number(parts.hour) };
    }
    if (cell.hours) cell.hours[cell.hour] = (cell.hours[cell.hour] || 0) + steps;
  }
  return { days: [...byDate].map(([date, hours]) => ({ date, hours })) };
}

// ---- body ----
function bodyView(store, { days, timeZone, date }) {
  const end = latestDate(store, timeZone, date);
  const rows = store.getBody()
    .map((r) => ({ ...r, date: localDate(r.ts, timeZone) }))
    .filter((r) => r.date <= end);
  const heightCm = rows.filter((r) => r.heightCm > 0).at(-1)?.heightCm ?? null;
  const start = end && addDays(end, 1 - days);
  // The last weighing of each local day.
  const byDate = new Map();
  for (const r of rows) {
    if (r.weightKg > 0) byDate.set(r.date, r.weightKg);
  }
  const weight = [...byDate].filter(([date]) => date >= start).map(([date, kg]) => ({ date, kg }));
  return {
    bodyFat: (end ? store.getMetricsRange(start, end) : [])
      .filter((r) => r.bodyFatPct != null)
      .map((r) => ({ date: r.date, pct: r.bodyFatPct })),
    weight,
    height: heightCm,
    bmi: heightCm ? weight.map(({ date, kg }) => ({ date, value: round1(kg / (heightCm / 100) ** 2) })) : [],
  };
}

// ---- long term ----
// One row per date with anything stored in [from, to].
function longTermRows(store, from, to, timeZone) {
  const rows = new Map();
  const put = (date, fields) => {
    if (!rows.has(date)) rows.set(date, { date });
    Object.assign(rows.get(date), fields);
  };
  for (const m of store.getMetricsRange(from, to)) {
    put(m.date, { steps: m.steps, restingHr: m.restingHr, hrv: m.hrv, azm: m.azmTotal });
  }
  for (const s of store.getScoresRange(from, to)) {
    put(s.date, { load: s.load, sleepScore: s.sleep, recovery: s.recovery });
  }
  const clock = (instant) => (instant ? clockMinutes(instant, timeZone) : null);
  for (const n of nightsOf(store.getSleepSessions(from, to))) {
    put(n.date, { asleepMin: n.asleepMin, efficiency: n.efficiency, bedtime: clock(n.start), wake: clock(n.end) });
  }
  // A day early in UTC covers every time zone. Oldest first: the last weighing wins.
  for (const { ts, weightKg } of store.getBody(`${addDays(from, -1)}T00:00:00Z`)) {
    if (!(weightKg > 0)) continue;
    const date = localDate(ts, timeZone);
    if (date >= from && date <= to) put(date, { weight: weightKg });
  }
  return [...rows.values()];
}

function longTermView(store, { date, timeZone, now = new Date() }) {
  const end = latestDate(store, timeZone, date);
  const options = { end, today: localDate(now, timeZone) };
  // The months reach furthest back.
  const rows = end ? longTermRows(store, `${monthsEnding(end, MONTHS)[0]}-01`, end, timeZone) : [];
  return {
    end,
    workDays: store.getSettings().workDays,
    ...periodTrends(rows, options),
    weekdays: weekdayStats(rows, options),
  };
}

// ---- workouts and heart rhythm ----
// With a `date`, only those started before that local day ended.
function workoutsView(store, { limit, offset, date, timeZone }) {
  const before = date ? dayBounds(date, timeZone)[1] : undefined;
  return { total: store.countWorkouts(before), workouts: store.getWorkouts({ limit, offset, before }) };
}

// An ECG as the device reported it, without the waveform.
function ecgSummary({ id, start, avgHr, result, samplingHz, scaling }, samples) {
  const hz = Number(samplingHz);
  return {
    id, start, avgHr, result, samplingHz, scaling,
    seconds: hz > 0 && samples ? round1(samples / hz) : null,
  };
}

function heartRhythmView(store) {
  return { ecg: store.getEcgSummaries().map((e) => ecgSummary(e, e.samples)), irn: store.getIrn() };
}

function ecgView(store, id) {
  const ecg = store.getEcgById(id);
  if (!ecg) return null;
  const waveform = ecg.waveform || [];
  return { ...ecgSummary(ecg, waveform.length), waveform };
}

// The newest item of the last NOTICE_DAYS days that Home should point out: an
// atrial fibrillation result or an irregular rhythm notification, or null.
function rhythmNotice(store, now = new Date()) {
  const since = now.getTime() - NOTICE_DAYS * 86400000;
  const items = [
    ...store.getEcgSummaries().filter((e) => e.result === 'ATRIAL_FIBRILLATION').map((e) => ({ type: 'ecg', ...e })),
    ...store.getIrn().map((n) => ({ type: 'irn', ...n })),
  ].filter((x) => Date.parse(x.start) >= since)
    .sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
  if (!items.length) return null;
  const { type, id, start, result = null } = items[0];
  return { type, id, start, result };
}

// ---- training ----
function trainingView(store, { days, timeZone, date }) {
  const first = [store.dateSpan('daily').first, store.dateSpan('scores').first].filter(Boolean).sort()[0];
  const end = latestDate(store, timeZone, date);
  if (!first || !end) return [];
  const byDate = (rows) => new Map(rows.map((r) => [r.date, r]));
  const scores = byDate(store.getScoresRange(first, end));
  const metrics = byDate(store.getMetricsRange(first, end));
  // Averaged over the whole history, so the range shown does not change them.
  const dates = datesFrom(first, end);
  const loads = dates.map((d) => scores.get(d)?.load ?? null);
  const load7 = formulas.ewma(loads, 7);
  const load28 = formulas.ewma(loads, 28);
  const start = addDays(end, 1 - days);
  return dates.map((date, i) => {
    const s = scores.get(date) || {};
    const m = metrics.get(date) || {};
    return {
      date,
      load: loads[i],
      trimp: s.trimp ?? null,
      load7: round1(load7[i]),
      load28: round1(load28[i]),
      zones: { fat: m.azmFat ?? null, cardio: m.azmCardio ?? null, peak: m.azmPeak ?? null },
      vo2: s.vo2 ?? null,
      fitnessAge: s.fitnessAge ?? null,
      vo2Device: m.vo2MaxDevice ?? null,
      zoneMin: m.zoneMin ?? null,
      hrZones: m.hrZones ?? null,
    };
  }).filter((row) => row.date >= start);
}

module.exports = {
  latestDate, dayView, sleepView, heatmapView, bodyView, workoutsView, heartRhythmView, ecgView, rhythmNotice,
  trainingView, longTermView,
};
