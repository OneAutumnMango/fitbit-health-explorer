// sync.js — decides what to fetch from the Google Health API, persists it to the
// local store and rescores. Builds one flat record per calendar date from the
// getDashboard() output, so there is a single fetch path.
const scoring = require('../core/scoring');
const { localDate, dayBounds } = require('../core/dates');
const { addDays } = require('../core/baselines');

const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;
const OVERLAP = 120 * MINUTE; // samples can arrive this late
const MAX_REREAD = 7 * DAY; // how far before its mark a silent type is re-read
// Intraday data: [fetcher, store method, newestSample kind, name in `failed`].
const INTRADAY = [
  ['heartRate', 'upsertHrMinutes', 'hr', 'heartRateSamples'],
  ['steps', 'upsertStepMinutes', 'steps', 'stepSamples'],
  ['spo2', 'upsertSpo2', 'spo2', 'spo2Samples'],
  ['hrvSamples', 'upsertHrvSamples', 'hrvSample', 'hrvSamples'],
];

// Google will go on refusing this request, so there is no point in retrying it.
const isPermanent = (error) => [400, 403, 404].includes(error.status);

// The session that stands for a date: the main one, else the longest night,
// else the longest nap.
function mainSleep(sessions) {
  const rank = (s) => (s.main ? 2 : s.nap ? 0 : 1);
  return [...sessions].sort((a, b) => rank(b) - rank(a) || (b.durationMin || 0) - (a.durationMin || 0))[0];
}

function sleepFields(s) {
  return {
    sleepDurationMin: s.durationMin,
    sleepAsleepMin: s.asleepMin,
    sleepEfficiency: s.durationMin ? Math.round((s.asleepMin / s.durationMin) * 100) : null,
    sleepStages: s.stages,
    sleepStageTimeline: s.stageTimeline,
    sleepStart: s.start,
    sleepEnd: s.end,
    sleepToSleepMin: s.toSleepMin ?? null,
    sleepAfterWakeMin: s.afterWakeMin ?? null,
  };
}

// Sessions grouped by their `date` -> { date: sleep fields of that date }.
function sleepByDate(sessions) {
  const byDate = new Map();
  for (const s of sessions) {
    if (!byDate.has(s.date)) byDate.set(s.date, []);
    byDate.get(s.date).push(s);
  }
  return Object.fromEntries([...byDate].map(([date, list]) => [date, sleepFields(mainSleep(list))]));
}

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
  (rec.hrv?.series || []).forEach((p) => put(p.date, { hrv: p.value, ...p.extra }));
  (rec.spo2?.series || []).forEach((p) => put(p.date, { spo2: p.value, ...p.extra }));
  (rec.respiratoryRate?.series || []).forEach((p) => put(p.date, { respiratoryRate: p.value }));

  const act = dash.activity || {};
  (act.steps?.series || []).forEach((p) => put(p.date, { steps: p.value }));
  (act.activeEnergy?.series || []).forEach((p) => put(p.date, { activeEnergyKcal: p.value }));
  (act.heartRate?.series || []).forEach((p) => put(p.date, { hrAvg: p.avg, hrMin: p.min, hrMax: p.max }));
  (act.activeZoneMinutes?.series || []).forEach((p) =>
    put(p.date, { azmTotal: p.total, azmFat: p.fat, azmCardio: p.cardio, azmPeak: p.peak }));

  // Attribute each sleep session to its wake (end) date.
  const sessions = (dash.sleep?.sessions || []).filter((session) => session.end)
    .map((session) => ({ ...session, date: localDate(session.end, timeZone) }));
  for (const [date, fields] of Object.entries(sleepByDate(sessions))) put(date, fields);

  return records;
}

const NO_SLEEP = Object.fromEntries(Object.keys(sleepFields({ stages: null })).map((key) => [key, null]));

// Set the sleep fields of `dates` from the sessions stored for them, clearing
// those of a date that has none left.
function rebuildSleep(store, dates) {
  const records = {};
  for (const date of dates) {
    const sessions = store.getSleepSessions(date, date);
    if (sessions.length) records[date] = sleepFields(mainSleep(sessions));
    else if (store.getDailyMetric(date)) records[date] = NO_SLEEP;
  }
  store.upsertManyDailyMetrics(records);
}

// Move stored sleep to its dates in `timeZone`.
function redateSleep(store, timeZone) {
  store._transaction(() => rebuildSleep(store, store.redateSleepSessions(timeZone)));
}

// Persist a dashboard's daily records and sleep sessions. The sleep fields of
// each date in [from, to] (inclusive, `to` optional) come from all the sessions
// stored for it; other dates keep what they have, because a fetch may hold only
// part of their sleep. A date that a revised session left or moved to is rebuilt
// wherever it is. Returns the dates written.
function storeDashboard(store, dash, { timeZone = 'UTC', from, to } = {}) {
  const records = buildRecords({ ...dash, sleep: undefined }, { timeZone });
  const moved = store.upsertSleepSessions(dash.sleep?.sessions || [], timeZone);
  for (const [date, fields] of Object.entries(sleepByDate(store.getSleepSessions(from, to)))) {
    records[date] = { ...records[date], ...fields };
  }
  store.upsertManyDailyMetrics(records);
  rebuildSleep(store, moved);
  return [...new Set([...Object.keys(records), ...moved])];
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

// Run one fetch-and-store task, noting a failure instead of stopping the sync.
async function attempt(name, errors, task) {
  try {
    await task();
    return true;
  } catch (error) {
    console.log(`[sync ${new Date().toISOString()}] "${name}" failed: ${error.message}`);
    errors.push({ name, status: error.status });
    return false;
  }
}

// Merge rows that carry a `date` into the daily records.
function mergeDaily(store, rows) {
  store.upsertManyDailyMetrics(Object.fromEntries(rows.map(({ date, ...fields }) => [date, fields])));
}

// The data types outside the dashboard, over the dates [from, tomorrow).
async function syncExtras({ store, fetchers, from, today, errors }) {
  const tomorrow = addDays(today, 1);
  const tasks = {
    totals: async () => mergeDaily(store, await fetchers.totals(from, tomorrow)),
    skinTemperature: async () => mergeDaily(store, await fetchers.skinTemperature(from, tomorrow)),
    workouts: async () => store.upsertWorkouts(await fetchers.workouts(from, tomorrow)),
    body: async () => store.upsertBody(await fetchers.body(addDays(today, -89), tomorrow)),
    ecg: async () => store.upsertEcg(await fetchers.ecg(from)),
    vo2Max: async () => mergeDaily(store, await fetchers.vo2Max(from, tomorrow)),
    bodyFat: async () => mergeDaily(store, await fetchers.bodyFat(addDays(today, -89), tomorrow)),
    respiratorySleep: async () => mergeDaily(store, await fetchers.respiratorySleep(from, tomorrow)),
    hrZones: async () => mergeDaily(store, await fetchers.hrZones(from, tomorrow)),
    zoneTime: async () => mergeDaily(store, await fetchers.zoneTime(from, tomorrow)),
    irregularRhythm: async () => store.upsertIrn(await fetchers.irregularRhythm()),
    device: async () => {
      const tracker = await fetchers.device();
      if (tracker) store.setSetting('tracker', tracker);
    },
  };
  for (const [name, task] of Object.entries(tasks)) await attempt(name, errors, task);
}

// Where to resume a type: just before its newest sample. `mark` is the time up to
// which it was last fetched completely; it limits the cost of a sensor that has
// stopped reporting, without cutting short the catch-up after time offline.
function resumeFrom(newest, mark, yesterday) {
  const marked = mark ? Date.parse(mark) : null;
  let start;
  if (newest) {
    start = Date.parse(newest) - OVERLAP;
    if (mark) start = Math.max(start, marked - MAX_REREAD);
  } else {
    start = mark ? Math.min(yesterday, marked - OVERLAP) : yesterday;
  }
  // Whole minutes, so that a minute is never aggregated from part of its samples.
  return Math.floor(start / MINUTE) * MINUTE;
}

// Fetch new samples up to `now`, in chunks of at most a day, each stored before
// the next is fetched. Once per local day, go back to the start of two days ago.
// `refreshed` is true when that daily re-fetch was due and every type either
// succeeded or is permanently refused. `hrFrom` is the oldest heart-rate minute
// stored, or null.
async function syncIntraday({ store, fetchers, timeZone, today, now, errors }) {
  const refresh = store.getSyncState().intradayRefreshed !== today;
  const startOf = (daysAgo) => Date.parse(dayBounds(addDays(today, -daysAgo), timeZone)[0]);
  let hrFrom = null;
  for (const [fetcher, upsert, kind, name] of INTRADAY) {
    const mark = store.getSyncState().intradayMarks?.[kind];
    let start = resumeFrom(store.newestSample(kind), mark, startOf(1));
    // The earlier of the two, so that no gap is left behind the newest sample.
    if (refresh) start = Math.min(start, startOf(2));
    await attempt(name, errors, async () => {
      for (let from = start; from < now.getTime(); from += DAY) {
        const to = Math.min(from + DAY, now.getTime());
        const upTo = new Date(to).toISOString();
        const rows = await fetchers[fetcher](new Date(from).toISOString(), upTo);
        store[upsert](rows);
        if (kind === 'hr') {
          for (const { minute } of rows) if (!hrFrom || minute < hrFrom) hrFrom = minute;
        }
        const marks = store.getSyncState().intradayMarks || {};
        // A re-fetch begins in the past: the mark never moves backwards.
        if (!(marks[kind] >= upTo)) store.setSyncState({ intradayMarks: { ...marks, [kind]: upTo } });
      }
    });
  }
  const names = INTRADAY.map(([, , , name]) => name);
  return { refreshed: refresh && errors.filter((e) => names.includes(e.name)).every(isPermanent), hrFrom };
}

// Another account's history is not the one fetched so far: start over.
function noteAccount(store, account) {
  if (!account) return;
  const known = store.getSyncState().account;
  if (known === account) return;
  store.setSyncState({
    account,
    ...(known && {
      backfill: null, gap: null, gapFrom: null, gapTo: null, lastSyncedDate: null, intradayMarks: null, intradayRefreshed: null,
    }),
  });
}

// A sync window cut short after a long time offline leaves [last synced, window)
// for the history fetch to get. While syncs stay incomplete the window moves on:
// the end follows it, in a pending gap or as a new one. `gapTo` is the end noted.
function noteGap(store, fetchStart) {
  const { lastSyncedDate: last, gap, gapFrom, gapTo } = store.getSyncState();
  if (!last || last >= fetchStart) return;
  const seen = gapFrom === last && !!gapTo;
  if (seen && gapTo >= fetchStart) return;
  let from = gap && gap.from < last ? gap.from : last;
  if (seen) from = gap ? gap.from : gapTo;
  store.setSyncState({ gap: { ...(seen && gap), from, to: fetchStart }, gapFrom: last, gapTo: fetchStart });
}

// A full rescore that fails must not stop the fetches; a later sync retries it.
async function rescoreForSync(store) {
  store.setSyncState({ rescorePending: true });
  try {
    await scoring.rescoreAll(store);
    store.setSyncState({ rescorePending: false });
  } catch (error) {
    console.log(`[sync ${new Date().toISOString()}] rescore failed: ${error.message}`);
  }
}

// Fetch the sync window, persist it and rescore. `timeZone` overrides the
// account's zone. `health` is the API client (injected for tests).
async function runSync({ store, accessToken, health, timeZone = null, now = new Date() }) {
  const fetchedZone = timeZone ? null : await health.getTimeZone({ accessToken });
  const zone = timeZone || fetchedZone || store.getSetting('timeZone') || 'UTC';
  noteAccount(store, await health.getAccountId?.({ accessToken }));
  const { fetchStart, today, days } = computeSyncWindow(store, { today: localDate(now, zone) });
  const dash = await health.getDashboard({ days, accessToken, timeZone: zone, now });

  const results = metricResults(dash);
  const errors = results.filter(([, result]) => result.error)
    .map(([name, result]) => ({ name, status: result.status }));
  if (errors.length === results.length) {
    throw new Error(`Could not fetch any data: ${results[0]?.[1].error || 'empty response'}`);
  }

  const before = store.getSettings();
  noteGap(store, fetchStart);
  if ((before.timeZone || 'UTC') !== zone) redateSleep(store, zone);
  const dates = storeDashboard(store, dash, { timeZone: zone, from: fetchStart });

  store.setSetting('timeZone', zone);
  if (dash.profile && !dash.profile.error) store.setSetting('profile', dash.profile);
  if (dash.exercise && !dash.exercise.error) store.setSetting('lastExercise', dash.exercise);
  const device = firstDevice(dash);
  if (device) store.setSetting('device', device);

  // A new zone or age changes every day's inputs. Started at once, so that a
  // crash during the requests below cannot leave the old scores for good.
  const settings = store.getSettings();
  const changed = (before.timeZone || 'UTC') !== zone || settings.profile?.age !== before.profile?.age;
  if (changed || store.getSyncState().rescorePending) await rescoreForSync(store);

  let intraday = { refreshed: false, hrFrom: null };
  if (health.createFetchers) {
    const fetchers = health.createFetchers(accessToken);
    await syncExtras({ store, fetchers, from: fetchStart, today, errors });
    intraday = await syncIntraday({ store, fetchers, timeZone: zone, today, now, errors });
  }

  // An incomplete run keeps lastSyncedDate, so the window is fetched again. A
  // permanent refusal would never complete, so it does not count.
  store.setSyncState({
    lastSyncAt: new Date().toISOString(),
    ...(errors.every(isPermanent) ? { lastSyncedDate: today } : {}),
    ...(intraday.refreshed ? { intradayRefreshed: today } : {}),
  });

  // The days from the oldest one written, and those that look back on them.
  const oldest = [
    fetchStart,
    ...dates,
    ...(dash.sleep?.sessions || []).filter((s) => s.end).map((s) => localDate(s.end, zone)),
    ...(intraday.hrFrom ? [localDate(intraday.hrFrom, zone)] : []),
  ].sort()[0];
  scoring.recomputeRange(store, oldest, addDays(today, scoring.SCORE_REACH_DAYS));

  return { datesWritten: dates.length, failed: errors.map((e) => e.name) };
}

module.exports = { buildRecords, computeSyncWindow, runSync, storeDashboard, mergeDaily, isPermanent, mainSleep, redateSleep };
