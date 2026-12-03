// insights.js — read-only view payloads built from the local store.
const scoring = require('./scoring');
const { addDays } = require('./baselines');

// Trend series for the last `days` stored days.
function getTrends(store, { days = 30 } = {}) {
  const all = store.getAllMetrics();
  const end = all.length ? all[all.length - 1].date : null;
  const start = end ? addDays(end, -(days - 1)) : null;
  return {
    range: { start, end, days },
    metrics: start ? store.getMetricsRange(start, end) : [],
    scores: start ? store.getScoresRange(start, end) : [],
  };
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

// Insights from the local store. Returns null if nothing is stored.
function getCachedInsights(store, { days = 30 } = {}) {
  const payload = assembleFromStore(store, days);
  if (!payload) return null;
  payload.cached = true;
  return payload;
}

module.exports = {
  getTrends, getCachedInsights, buildDashboardFromStore, refreshCachedScoresIfNeeded, assembleFromStore,
};
