// insights.js — read-only view payloads built from the local store.
// With a `date` (null = latest), nothing dated after it is read, except by the
// heart rhythm notice.
const { addDays } = require('./baselines');
const { latestDate, rhythmNotice } = require('./queries');
const { compare } = require('./compare');
const { vitalsWatch } = require('./vitals');
const { dayBounds, localDate } = require('./dates');

// The daily metrics up to `date`, ascending, and where ranges over them end: on
// `date` if it is earlier than the newest data, else on the newest record.
function metricsAsOf(store, { date = null, timeZone = 'UTC' }) {
  const all = store.getMetricsRange(undefined, date);
  const past = date && date < latestDate(store, timeZone);
  return { all, end: past ? date : all.at(-1)?.date ?? null };
}

// Trend series for the last `days` stored days.
function getTrends(store, { days = 30, date, timeZone } = {}) {
  const { end } = metricsAsOf(store, { date, timeZone });
  const start = end ? addDays(end, -(days - 1)) : null;
  return {
    range: { start, end, days },
    metrics: start ? store.getMetricsRange(start, end) : [],
    scores: start ? store.getScoresRange(start, end) : [],
  };
}

// The workouts of the last sync, without those started after `date`.
function exerciseAsOf(store, { date, timeZone = 'UTC' }) {
  const exercise = store.getSetting('lastExercise') || { workouts: [] };
  if (!date) return exercise;
  const before = Date.parse(dayBounds(date, timeZone)[1]);
  return { ...exercise, workouts: exercise.workouts.filter((w) => Date.parse(w.start) < before) };
}

// Rebuild the dashboard shape purely from cached store records (no API call).
function buildDashboardFromStore(store, days, { date, timeZone } = {}) {
  const { all, end } = metricsAsOf(store, { date, timeZone });
  if (!all.length) return null;
  const start = addDays(end, -(days - 1));
  const newest = store.getMetricsRange(start, end).reverse(); // newest-first
  const device = store.getSetting('device') || undefined;

  const simple = (key, unit) => {
    const series = newest
      .filter((r) => typeof r[key] === 'number' && Number.isFinite(r[key]))
      .map((r) => ({ date: r.date, value: r[key], device }));
    return { unit, latest: series[0] || null, series };
  };
  const heartRate = () => {
    const series = newest
      .filter((r) => r.hrAvg != null)
      .map((r) => ({ date: r.date, avg: r.hrAvg, min: r.hrMin, max: r.hrMax }));
    return { unit: 'bpm', latest: series[0] || null, series };
  };
  const azm = () => {
    const series = newest
      .filter((r) => r.azmTotal != null)
      .map((r) => ({ date: r.date, total: r.azmTotal, fat: r.azmFat, cardio: r.azmCardio, peak: r.azmPeak }));
    return { unit: 'min', latest: series[0] || null, series };
  };
  const sessions = newest
    .filter((r) => r.sleepDurationMin != null)
    .map((r) => ({
      start: r.sleepStart, end: r.sleepEnd, durationMin: r.sleepDurationMin,
      asleepMin: r.sleepAsleepMin, stages: r.sleepStages || {}, stageTimeline: r.sleepStageTimeline || [],
      type: 'STAGES', device,
    }));

  return {
    meta: { days, generatedAt: store.getSyncState().lastSyncAt, cached: true },
    profile: store.getSetting('profile') || {},
    recovery: {
      restingHeartRate: simple('restingHr', 'bpm'),
      hrv: simple('hrv', 'ms'),
      spo2: simple('spo2', '%'),
      respiratoryRate: simple('respiratoryRate', '/min'),
    },
    activity: {
      steps: simple('steps', 'steps'),
      activeEnergy: simple('activeEnergyKcal', 'kcal'),
      heartRate: heartRate(),
      activeZoneMinutes: azm(),
    },
    sleep: { latest: sessions[0] || null, sessions },
    exercise: exerciseAsOf(store, { date, timeZone }),
  };
}

function cachedScores(store, days, asOf) {
  const allScores = store.getScoresRange(undefined, asOf);
  if (!allScores.length) return { date: null, today: null, series: [] };
  const date = allScores[allScores.length - 1].date;
  return {
    date,
    today: store.getScores(date),
    series: store.getScoresRange(addDays(date, -(days - 1)), date),
  };
}

// The newest day (up to `asOf`) with steps, sleep or resting heart rate against
// the days before it, or null if there is none. A date whose stored sleep sessions
// are all naps holds nap minutes as its sleep, so it counts as without sleep.
function cachedCompare(store, asOf) {
  const sessions = store.getSleepSessions(undefined, asOf);
  const napOnly = new Set(sessions.map((s) => s.date));
  for (const s of sessions) if (!s.nap) napOnly.delete(s.date);
  const records = store.getMetricsRange(undefined, asOf)
    .map((r) => (napOnly.has(r.date) ? { ...r, sleepAsleepMin: null } : r));
  const newest = records.findLast((r) => [r.steps, r.sleepAsleepMin, r.restingHr].some(Number.isFinite));
  return newest ? compare(records, newest.date, store.getSettings().sleepNeedBaseMinutes) : null;
}

// The vitals watch for the shown date, or the newest date with any data: an old
// result must not pass as current when only the daily records lag behind. In the
// latest view (no date, or one after all data) a result from before yesterday is
// not current either: syncing stopped.
function cachedVitals(store, { date, now, timeZone }) {
  const newest = latestDate(store, timeZone);
  const vitals = vitalsWatch(store.getMetricsRange(undefined, date), latestDate(store, timeZone, date));
  const stale = (!date || date > newest) && vitals && vitals.date < addDays(localDate(now, timeZone), -1);
  return stale ? null : vitals;
}

// Assemble the full insights payload purely from the local store (no network).
function assembleFromStore(store, days, { date, now = new Date(), timeZone } = {}) {
  const dashboard = buildDashboardFromStore(store, days, { date, timeZone });
  if (!dashboard) return null;
  return {
    dashboard,
    scores: cachedScores(store, days, date),
    compare: cachedCompare(store, date),
    vitals: cachedVitals(store, { date, now, timeZone }),
    sync: store.getSyncState(),
  };
}

// Insights from the local store. Returns null if there are no daily metrics (up
// to `date`), unless there is a heart rhythm notice: then `dashboard` is null.
function getCachedInsights(store, { days = 30, now = new Date(), date, timeZone } = {}) {
  const notice = rhythmNotice(store, now);
  let payload = assembleFromStore(store, days, { date, now, timeZone });
  if (!payload) {
    if (!notice) return null;
    payload = { dashboard: null, scores: cachedScores(store, days, date), compare: null, vitals: null, sync: store.getSyncState() };
  }
  payload.cached = true;
  payload.tracker = store.getSetting('tracker') ?? null;
  payload.notice = notice;
  return payload;
}

module.exports = {
  getTrends, getCachedInsights, buildDashboardFromStore, assembleFromStore,
};
