// sync.js — decides what to fetch from the Google Health API, persists it to the
// local store and rescores. Builds one flat record per calendar date from the
// getDashboard() output, so there is a single fetch path.
const scoring = require('../core/scoring');
const { localDate } = require('../core/dates');
const { addDays, todayISO } = require('../core/baselines');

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

// The dates to (re)fetch: from the last complete sync, always covering the last
// few days so late-arriving data is captured, within the retained history.
function computeSyncWindow(store, { today, historyDays = 90, overlapDays = 3 }) {
  const earliest = addDays(today, -(historyDays - 1));
  const last = store.getSyncState().lastSyncedDate;
  let fetchStart = addDays(today, -(overlapDays - 1));
  if (!last) fetchStart = earliest;
  else if (last < fetchStart) fetchStart = last;
  if (fetchStart < earliest) fetchStart = earliest;
  const days = Math.round((Date.parse(today) - Date.parse(fetchStart)) / 86400000) + 1;
  return { fetchStart, today, days };
}

// Each metric of a dashboard as [name, result].
function metricResults(dash) {
  return [
    ['profile', dash.profile],
    ...Object.entries(dash.recovery || {}),
    ...Object.entries(dash.activity || {}),
    ['sleep', dash.sleep],
    ['exercise', dash.exercise],
  ].filter(([, result]) => result);
}

// Display name of the tracker, from whichever fresh record carries one.
function firstDevice(dash) {
  return dash.sleep?.latest?.device
    || dash.exercise?.workouts?.[0]?.device
    || dash.recovery?.restingHeartRate?.latest?.device
    || null;
}

// Fetch the sync window, persist it and rescore. `timeZone` overrides the
// account's zone. `health` is the API client (injected for tests).
async function runSync({ store, accessToken, health, timeZone = null }) {
  const fetchedZone = timeZone ? null : await health.getTimeZone({ accessToken });
  const zone = timeZone || fetchedZone || store.getSetting('timeZone') || 'UTC';
  const { fetchStart, today, days } = computeSyncWindow(store, { today: todayISO(zone) });
  const dash = await health.getDashboard({ days, accessToken, timeZone: zone });

  const results = metricResults(dash);
  const failed = results.filter(([, result]) => result.error).map(([name]) => name);
  if (failed.length === results.length) {
    throw new Error(`Could not fetch any data: ${results[0]?.[1].error || 'empty response'}`);
  }

  const records = buildRecords(dash, { timeZone: zone });
  // Sleep is paged by session count, so a date before the window may be cut off
  // after its nap. Leave what is already stored for those dates.
  for (const [date, record] of Object.entries(records)) {
    if (date >= fetchStart) continue;
    for (const key of Object.keys(record)) if (key.startsWith('sleep')) delete record[key];
    if (Object.keys(record).length === 1) delete records[date];
  }
  store.upsertManyDailyMetrics(records);

  if (fetchedZone) store.setSetting('timeZone', fetchedZone);
  if (dash.profile && !dash.profile.error) store.setSetting('profile', dash.profile);
  if (dash.exercise && !dash.exercise.error) store.setSetting('lastExercise', dash.exercise);
  const device = firstDevice(dash);
  if (device) store.setSetting('device', device);

  // An incomplete run keeps lastSyncedDate, so the window is fetched again.
  store.setSyncState({
    lastSyncAt: new Date().toISOString(),
    ...(failed.length ? {} : { lastSyncedDate: today }),
  });
  scoring.recomputeAll(store);

  return { datesWritten: Object.keys(records).length, failed };
}

module.exports = { buildRecords, computeSyncWindow, runSync };
