// sync.js — pulls daily metrics from the Google Health API and persists them
// to the local data store. Builds one flat record per calendar date from the
// already-proven getDashboard() output, so there is a single fetch path.
const health = require('./health-client');
const { localDate } = require('./dates');
const { getStore } = require('./db');

// Flatten a getDashboard() result into { 'YYYY-MM-DD': {metric record} }.
// Exported for unit testing with synthetic dashboards (no network needed).
function buildRecords(dash, { timeZone = 'UTC' } = {}) {
  const records = {};
  const put = (date, patch) => {
    if (!date) return;
    records[date] = Object.assign(records[date] || { date }, patch);
  };

  const rec = dash.recovery || {};
  (rec.restingHeartRate?.series || []).forEach((p) => put(p.date, { restingHr: p.value }));
  (rec.hrv?.series || []).forEach((p) => put(p.date, { hrv: p.value }));
  (rec.spo2?.series || []).forEach((p) => put(p.date, { spo2: p.value }));
  (rec.respiratoryRate?.series || []).forEach((p) => put(p.date, { respiratoryRate: p.value }));

  const act = dash.activity || {};
  (act.steps?.series || []).forEach((p) => put(p.date, { steps: p.value }));
  (act.activeEnergy?.series || []).forEach((p) => put(p.date, { activeEnergyKcal: p.value }));
  (act.heartRate?.series || []).forEach((p) => put(p.date, { hrAvg: p.avg, hrMin: p.min, hrMax: p.max }));
  (act.activeZoneMinutes?.series || []).forEach((p) =>
    put(p.date, { azmTotal: p.total, azmFat: p.fat, azmCardio: p.cardio, azmPeak: p.peak }));

  // Attribute each sleep session to its wake (end) date.
  // The longest session of a date wins, so a nap never replaces the night.
  const longestFirst = [...(dash.sleep?.sessions || [])]
    .sort((a, b) => (b.durationMin || 0) - (a.durationMin || 0));
  const seen = new Set();
  longestFirst.forEach((s) => {
    const date = s.end ? localDate(s.end, timeZone) : null;
    if (seen.has(date)) return;
    seen.add(date);
    const efficiency = s.durationMin ? Math.round((s.asleepMin / s.durationMin) * 100) : null;
    put(date, {
      sleepDurationMin: s.durationMin,
      sleepAsleepMin: s.asleepMin,
      sleepEfficiency: efficiency,
      sleepStages: s.stages,
      sleepStageTimeline: s.stageTimeline,
      sleepStart: s.start,
      sleepEnd: s.end,
    });
  });

  return records;
}

// Fetch the last `days` days and persist. Returns a summary.
async function sync({ days = 14, store = getStore() } = {}) {
  const dash = await health.getDashboard({ days });
  const records = buildRecords(dash);
  store.upsertManyDailyMetrics(records);

  if (dash.profile && !dash.profile.error) {
    store.setSetting('profile', dash.profile);
  }

  const dates = Object.keys(records).sort();
  store.setSyncState({
    lastSyncedDate: dates[dates.length - 1] || store.getSyncState().lastSyncedDate,
    lastSyncAt: new Date().toISOString(),
  });

  return { days, datesWritten: dates.length, latest: dates[dates.length - 1] || null };
}

// Initial history pull.
function backfill(days = 90, opts = {}) {
  return sync({ days, ...opts });
}

// Incremental top-up (default fortnight covers gaps + baseline freshness).
function syncRecent(days = 14, opts = {}) {
  return sync({ days, ...opts });
}

module.exports = { sync, backfill, syncRecent, buildRecords };
