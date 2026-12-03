// backfill.js — fetches older history, one small step at a time, newest first.
// Each stream keeps `cursor`, the oldest date it has completed, in sync state
// `backfill`. A cursor is saved only after its data is stored.
const scoring = require('../core/scoring');
const { localDate, dayBounds } = require('../core/dates');
const { addDays } = require('../core/baselines');
const { storeDashboard, mergeDaily, isPermanent } = require('./sync');

const CHUNK_DAYS = 30;
const DEFAULT_DAYS = 90;
// How long a stream that failed gives way to the others.
const DEFER_MS = 6 * 3600000;
// Intraday streams: name -> [fetcher, store method].
const INTRADAY = {
  hr: ['heartRate', 'upsertHrMinutes'],
  steps: ['steps', 'upsertStepMinutes'],
  spo2: ['spo2', 'upsertSpo2'],
};
const STREAMS = ['daily', ...Object.keys(INTRADAY)];

// The oldest date to fetch.
function backfillTarget(store, { today, startDate = null }) {
  return startDate || store.getSetting('profile')?.memberSince || addDays(today, -(DEFAULT_DAYS - 1));
}

// Every stream's state; a stream that has not started has its cursor at tomorrow.
function streamStates(store, today) {
  const saved = store.getSyncState().backfill || {};
  return STREAMS.map((name) => ({ name, cursor: addDays(today, 1), ...saved[name] }));
}

// `oldest` is the date down to which all streams are complete, not counting
// those Google currently refuses.
function backfillProgress(store, { target, today }) {
  const states = streamStates(store, today);
  const cursors = states.filter((s) => !s.refused).map((s) => s.cursor).sort();
  const newest = cursors.at(-1);
  return {
    done: states.every((s) => s.cursor <= target),
    oldest: newest && newest <= today ? newest : null,
    target,
  };
}

// The next stream to work on: the one with the newest cursor above the target.
// A stream that failed recently (`failed`: when) is taken only if no other is
// left, the longest waiting first, so one bad day cannot starve the rest.
function nextStream(states, { target, today, now }) {
  const open = states.filter((s) => s.cursor > target && s.refused !== today);
  const ready = open.filter((s) => !s.failed || now - Date.parse(s.failed) >= DEFER_MS);
  if (ready.length) return ready.reduce((best, s) => (s.cursor > best.cursor ? s : best));
  return open.sort((a, b) => (a.failed < b.failed ? -1 : 1))[0] || null;
}

// 30 days of everything that is stored per day or per event, for [from, to).
// Returns false when Google refuses all of it. A transient error throws, at once,
// so that no further requests are made.
async function dailyChunk({ store, accessToken, health, zone, now, from, to, last }) {
  const dash = await health.getDashboard({ start: from, end: to, accessToken, timeZone: zone, now });
  // The profile and the latest workouts come along; backfill does not use them.
  const results = [...Object.values(dash.recovery || {}), ...Object.values(dash.activity || {}), dash.sleep]
    .filter(Boolean);
  storeDashboard(store, dash, { timeZone: zone, from, to: addDays(to, -1) });
  const transient = results.find((r) => r.error && !isPermanent(r));
  if (transient) throw Object.assign(new Error(transient.error), { status: transient.status });
  let accepted = results.filter((r) => !r.error).length;

  const fetchers = health.createFetchers(accessToken);
  const tasks = [
    ['totals', async () => mergeDaily(store, await fetchers.totals(from, to))],
    ['skinTemperature', async () => mergeDaily(store, await fetchers.skinTemperature(from, to))],
    ['workouts', async () => store.upsertWorkouts(await fetchers.workouts(from, to))],
    ['body', async () => store.upsertBody(await fetchers.body(from, to))],
    // ECG has no end filter, so one request from the target covers every chunk.
    ...(last ? [['ecg', async () => store.upsertEcg(await fetchers.ecg(from))]] : []),
  ];
  for (const [name, task] of tasks) {
    try {
      await task();
      accepted++;
    } catch (error) {
      if (!isPermanent(error)) throw error;
      console.log(`[backfill ${new Date().toISOString()}] "${name}" refused: ${error.message}`);
    }
  }
  return accepted > 0;
}

// One local day of one intraday type. Returns false when Google refuses it.
async function intradayDay({ store, accessToken, health, zone, now, name, date }) {
  const [fetcher, upsert] = INTRADAY[name];
  const [start, end] = dayBounds(date, zone);
  const to = new Date(Math.min(Date.parse(end), now.getTime())).toISOString();
  try {
    store[upsert](await health.createFetchers(accessToken)[fetcher](start, to));
    return true;
  } catch (error) {
    if (!isPermanent(error)) throw error;
    console.log(`[backfill ${new Date().toISOString()}] "${name}" refused: ${error.message}`);
    return false;
  }
}

// Scores look back over earlier days, so new data for [from, last] can change
// them only up to that many days later.
function rescore(store, from, last) {
  const reach = Math.max(scoring.SCORE_REACH_DAYS, store.getSetting('baselineWindowDays') || 0);
  scoring.recomputeRange(store, from, addDays(last, reach));
}

// Fetch and store one chunk. `remaining` says whether another step can run now.
// The time zone is the one the last sync stored: no request is spent on it.
async function backfillStep({
  store, accessToken, health, timeZone = null, now = new Date(), startDate = null,
}) {
  const zone = timeZone || store.getSetting('timeZone') || 'UTC';
  const today = localDate(now, zone);
  const target = backfillTarget(store, { today, startDate });
  const stream = nextStream(streamStates(store, today), { target, today, now });
  if (!stream) return { remaining: false };

  const { name, cursor } = stream;
  const context = { store, accessToken, health, zone, now };
  const save = (state) => store.setSyncState({
    backfill: { ...store.getSyncState().backfill, [name]: state },
  });
  let from;
  let accepted;
  try {
    if (name === 'daily') {
      from = addDays(cursor, -CHUNK_DAYS);
      if (from < target) from = target;
      accepted = await dailyChunk({ ...context, from, to: cursor, last: from === target });
      if (accepted) rescore(store, from, addDays(cursor, -1));
    } else {
      from = addDays(cursor, -1);
      accepted = await intradayDay({ ...context, name, date: from });
      // A day's heart rate feeds only that day's load.
      if (accepted && name === 'hr') scoring.recomputeRange(store, from, from);
    }
  } catch (error) {
    // The saved cursor stays, so the same dates are fetched again later.
    save({ cursor: store.getSyncState().backfill?.[name]?.cursor, failed: now.toISOString() });
    throw error;
  }

  save(accepted ? { cursor: from } : { cursor, refused: today });
  return { remaining: !!nextStream(streamStates(store, today), { target, today, now }) };
}

module.exports = { backfillStep, backfillProgress, backfillTarget };
