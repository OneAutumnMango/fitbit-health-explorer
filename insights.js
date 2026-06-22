// insights.js — main-process orchestrator that ties together API sync, local
// persistence, and scoring, then returns everything the dashboard UI needs.
const health = require('./health-client');
const sync = require('./sync');
const scoring = require('./scoring');
const { getStore } = require('./data-store');
const { addDays, todayISO } = require('./baselines');

// How much history we retain locally for baselines + 90-day trends.
const HISTORY_DAYS = 90;
// Always re-fetch the most recent N days so late-arriving data (last night's
// sleep, a workout synced this evening, backfilled intraday HR) is captured.
const OVERLAP_DAYS = 3;
// If we synced this recently and nothing is missing, skip the network entirely.
const FRESH_MS = 3 * 60 * 1000;

function diffDays(aIso, bIso) {
  return Math.round((Date.parse(bIso + 'T00:00:00Z') - Date.parse(aIso + 'T00:00:00Z')) / 86400000);
}

// Decide the minimal date window to (re)fetch from the API. Uses the per-date
// records already in the store plus a small overlap, so a typical refresh pulls
// only ~3 days instead of the full 90-day history.
function computeSyncWindow(store, { historyDays = HISTORY_DAYS, overlapDays = OVERLAP_DAYS } = {}) {
  const today = todayISO();
  const targetStart = addDays(today, -(historyDays - 1));
  const have = new Set(store.getMetricsRange(targetStart, today).map((m) => m.date));

  // Earliest date in the target range we don't yet have stored.
  let earliestMissing = null;
  for (let d = targetStart; d <= today; d = addDays(d, 1)) {
    if (!have.has(d)) { earliestMissing = d; break; }
  }

  // Fetch from the earlier of (first gap, overlap window), clamped to range.
  let fetchStart = addDays(today, -(overlapDays - 1));
  if (earliestMissing && earliestMissing < fetchStart) fetchStart = earliestMissing;
  if (fetchStart < targetStart) fetchStart = targetStart;

  return {
    today, targetStart, fetchStart, fetchEnd: today,
    days: diffDays(fetchStart, today) + 1,
    earliestMissing, isBackfill: have.size === 0, haveCount: have.size,
  };
}

// Trim a shaped series (newest-first) to the most recent n points.
function trimSeries(metric, n) {
  if (metric && Array.isArray(metric.series)) metric.series = metric.series.slice(0, n);
  return metric;
}
function trimDashboard(dash, days) {
  const r = dash.recovery || {};
  ['restingHeartRate', 'hrv', 'spo2', 'respiratoryRate'].forEach((k) => trimSeries(r[k], days));
  const a = dash.activity || {};
  ['steps', 'activeEnergy', 'heartRate', 'activeZoneMinutes'].forEach((k) => trimSeries(a[k], days));
  return dash;
}

// Incremental sync: fetch only the smart window, persist, score, then assemble
// the returned view from the STORE (which holds full history) so a 30-day view
// is complete even though we only pulled a few days off the network.
async function refreshAndGetInsights({ days = 30, force = false } = {}) {
  const store = getStore();
  const win = computeSyncWindow(store);
  const syncState = store.getSyncState();

  const nothingMissing = !win.earliestMissing;
  const recentlySynced = syncState.lastSyncAt &&
    (Date.now() - Date.parse(syncState.lastSyncAt)) < FRESH_MS;

  let fetchedRecords = 0;
  let skipped = false;

  if (!force && nothingMissing && recentlySynced) {
    // Fresh + complete: no network call needed.
    skipped = true;
  } else {
    // Pull only the incremental window (e.g. last 3 days), or a full backfill
    // on first run when the store is empty.
    const dash = await health.getDashboard({ days: win.days });
    const records = sync.buildRecords(dash);
    store.upsertManyDailyMetrics(records);
    if (dash.profile && !dash.profile.error) store.setSetting('profile', dash.profile);
    if (dash.exercise && !dash.exercise.error) store.setSetting('lastExercise', dash.exercise);
    const device = firstDevice(dash);
    if (device) store.setSetting('device', device);
    store.setSyncState({ lastSyncAt: new Date().toISOString(), lastSyncedDate: win.today });
    fetchedRecords = Object.keys(records).length;
    scoring.recomputeAll(store);
  }

  const payload = assembleFromStore(store, days);
  if (!payload) throw new Error('No health data available yet for your account.');
  payload.meta = {
    days,
    fetchedDays: skipped ? 0 : win.days,
    fetchedRecords,
    skipped,
    incremental: !win.isBackfill,
    window: skipped ? null : { start: win.fetchStart, end: win.fetchEnd },
    lastSyncAt: store.getSyncState().lastSyncAt,
  };
  return payload;
}

// Read-only trend data straight from the local store (no API call), so the UI
// can switch ranges instantly after an initial sync.
function getTrends({ days = 30 } = {}) {
  const store = getStore();
  const all = store.getAllMetrics();
  const end = all.length ? all[all.length - 1].date : null;
  const start = end ? addDays(end, -(days - 1)) : null;
  return {
    range: { start, end, days },
    metrics: start ? store.getMetricsRange(start, end) : [],
    scores: start ? store.getScoresRange(start, end) : [],
  };
}

// Find a device display name from a freshly-fetched dashboard (best effort).
function firstDevice(dash) {
  const s = dash.sleep && dash.sleep.latest && dash.sleep.latest.device;
  const w = dash.exercise && dash.exercise.workouts && dash.exercise.workouts[0] && dash.exercise.workouts[0].device;
  const r = dash.recovery && dash.recovery.restingHeartRate && dash.recovery.restingHeartRate.latest && dash.recovery.restingHeartRate.latest.device;
  return s || w || r || null;
}

// Rebuild the dashboard shape purely from cached store records (no API call).
function buildDashboardFromStore(store, days) {
  const all = store.getAllMetrics(); // ascending by date
  if (!all.length) return null;
  const end = all[all.length - 1].date;
  const start = addDays(end, -(days - 1));
  const newest = store.getMetricsRange(start, end).reverse(); // newest-first
  const device = store.getSetting('device') || undefined;

  const simple = (key, unit) => {
    const series = newest
      .filter((r) => typeof r[key] === 'number' && isFinite(r[key]))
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
    exercise: store.getSetting('lastExercise') || { workouts: [] },
  };
}

function cachedScores(store, days) {
  const allScores = store.getScoresRange();
  if (!allScores.length) return { date: null, today: null, series: [] };
  const date = allScores[allScores.length - 1].date;
  return {
    date,
    today: store.getScores(date),
    series: store.getScoresRange(addDays(date, -(days - 1)), date),
  };
}

// Ensure cached score fields stay in sync with local metrics/history changes.
function refreshCachedScoresIfNeeded(store) {
  const metrics = store.getAllMetrics();
  if (!metrics.length) return 0;
  const scores = store.getScoresRange();
  const latestDate = metrics[metrics.length - 1].date;
  const latestScore = store.getScores(latestDate);
  const countMismatch = scores.length !== metrics.length;
  const missingBioAge = !latestScore || latestScore.bioAge == null || !latestScore.detail || !latestScore.detail.bioAge;
  if (countMismatch || missingBioAge) return scoring.recomputeAll(store);
  return 0;
}

// Assemble the full insights payload purely from the local store (no network).
// Shared by the instant cached paint and the post-sync live render.
function assembleFromStore(store, days) {
  refreshCachedScoresIfNeeded(store);
  const dashboard = buildDashboardFromStore(store, days);
  if (!dashboard) return null;
  return {
    dashboard,
    scores: cachedScores(store, days),
    sync: store.getSyncState(),
  };
}

// Instant, API-free insights from the local cache. Returns null if nothing cached.
function getCachedInsights({ days = 30 } = {}) {
  const store = getStore();
  const payload = assembleFromStore(store, days);
  if (!payload) return null;
  payload.cached = true;
  return payload;
}

module.exports = {
  refreshAndGetInsights, trimDashboard, getTrends,
  getCachedInsights, buildDashboardFromStore, refreshCachedScoresIfNeeded,
  computeSyncWindow, assembleFromStore,
};
