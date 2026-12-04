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
// Raised when stored history must be fetched again for new fields, and the types
// that fetch them, by version; retrying `hrv` stores the whole dashboard (SpO2,
// sleep).
const FIELDS_VERSION = 2;
const REFETCH = { 1: ['hrv', 'vo2Max', 'bodyFat'], 2: ['respiratorySleep', 'hrZones', 'zoneTime'] };
// Intraday streams: name -> [fetcher, store method].
const INTRADAY = {
  hr: ['heartRate', 'upsertHrMinutes'],
  steps: ['steps', 'upsertStepMinutes'],
  spo2: ['spo2', 'upsertSpo2'],
  hrvSample: ['hrvSamples', 'upsertHrvSamples'],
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
// those Google currently refuses. `refused`, if present, names what Google
// refused and is still missing.
function backfillProgress(store, { target, today }) {
  const states = streamStates(store, today);
  const cursors = states.filter((s) => !s.refused).map((s) => s.cursor).sort();
  const newest = cursors.at(-1);
  const refused = [...new Set([
    ...states.filter((s) => s.refused).map((s) => s.name),
    ...Object.entries(missedTypes(store)).filter(([, m]) => !m.refetch).map(([name]) => name),
  ])];
  return {
    done: states.every((s) => s.cursor <= target) && !store.getSyncState().gap,
    oldest: newest && newest <= today ? newest : null,
    target,
    ...(refused.length && { refused }),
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

// The types of a daily chunk outside the dashboard: name -> fetch and store
// [from, to). Returns true when Google refused a part of it.
const EXTRAS = {
  totals: async ({ store, fetchers, from, to }) => {
    const rows = await fetchers.totals(from, to);
    mergeDaily(store, rows);
    return !!rows.refused;
  },
  skinTemperature: async ({ store, fetchers, from, to }) => mergeDaily(store, await fetchers.skinTemperature(from, to)),
  workouts: async ({ store, fetchers, from, to }) => store.upsertWorkouts(await fetchers.workouts(from, to)),
  body: async ({ store, fetchers, from, to }) => store.upsertBody(await fetchers.body(from, to)),
  vo2Max: async ({ store, fetchers, from, to }) => mergeDaily(store, await fetchers.vo2Max(from, to)),
  bodyFat: async ({ store, fetchers, from, to }) => mergeDaily(store, await fetchers.bodyFat(from, to)),
  respiratorySleep: async ({ store, fetchers, from, to }) => mergeDaily(store, await fetchers.respiratorySleep(from, to)),
  hrZones: async ({ store, fetchers, from, to }) => mergeDaily(store, await fetchers.hrZones(from, to)),
  zoneTime: async ({ store, fetchers, from, to }) => mergeDaily(store, await fetchers.zoneTime(from, to)),
  // ECG has no end filter, so one request from the target covers every chunk.
  ecg: async ({ store, fetchers, from }) => store.upsertEcg(await fetchers.ecg(from)),
};

// Run one of EXTRAS. Returns whether it was refused, and whether anything came.
async function extra(name, context) {
  try {
    return { accepted: true, refused: !!(await EXTRAS[name](context)) };
  } catch (error) {
    if (!isPermanent(error)) throw error;
    console.log(`[backfill ${new Date().toISOString()}] "${name}" refused: ${error.message}`);
    return { accepted: false, refused: true };
  }
}

// The dashboard metrics of [from, to), stored; returns their results by name.
// The profile and the latest workouts come along; backfill does not use them.
async function dashboard({ store, accessToken, health, zone, now, from, to }) {
  const dash = await health.getDashboard({ start: from, end: to, accessToken, timeZone: zone, now });
  const results = Object.entries({ ...dash.recovery, ...dash.activity, sleep: dash.sleep }).filter(([, r]) => r);
  storeDashboard(store, dash, { timeZone: zone, from, to: addDays(to, -1) });
  const transient = results.find(([, r]) => r.error && !isPermanent(r))?.[1];
  if (transient) throw Object.assign(new Error(transient.error), { status: transient.status });
  return Object.fromEntries(results);
}

// 30 days of everything that is stored per day or per event, for [from, to).
// `accepted` is false when Google refuses all of it; `refused` names what it
// refused. A transient error throws, at once, so that no further requests are made.
async function dailyChunk(context) {
  const results = Object.entries(await dashboard(context));
  const refused = results.filter(([, r]) => r.error).map(([name]) => name);
  let accepted = results.length > refused.length;

  const fetchers = context.health.createFetchers(context.accessToken);
  for (const name of Object.keys(EXTRAS)) {
    if (name === 'ecg' && !context.last) continue;
    const result = await extra(name, { ...context, fetchers });
    accepted ||= result.accepted;
    if (result.refused) refused.push(name);
  }
  return { accepted, refused };
}

// The types refused in chunks that were otherwise stored are kept in sync state
// `backfill.missed`: name -> { from, to (exclusive), tried, failed }. One with
// `refetch` has not been refused: it was queued by queueRefetch.
const missedTypes = (store) => store.getSyncState().backfill?.missed || {};

function saveMissed(store, name, entry) {
  const missed = { ...missedTypes(store), [name]: entry };
  if (!entry) delete missed[name];
  store.setSyncState({ backfill: { ...store.getSyncState().backfill, missed } });
}

function remember(store, names, { from, to, today }) {
  for (const name of names) {
    const old = missedTypes(store)[name];
    saveMissed(store, name, {
      from: old && old.from < from ? old.from : from, to: old && old.to > to ? old.to : to, tried: today,
    });
  }
}

// Retrying `hrv` asks for the whole dashboard, so what it refuses of these is
// remembered too, unless a range already missed holds the chunk: that pass is
// left as it is.
function rememberAlongside(store, results, { from, to, today }) {
  const names = ['spo2', 'sleep'].filter((name) => {
    const old = missedTypes(store)[name];
    return results[name]?.error && !(old && old.from <= from && old.to >= to);
  });
  remember(store, names, { from, to, today });
}

const recentlyFailed = (entry, now) => !!entry.failed && now - Date.parse(entry.failed) < DEFER_MS;

// A missed type to ask for again: not yet tried today.
function nextMissed(store, { today, now }) {
  return Object.entries(missedTypes(store)).find(([, m]) => m.tried !== today && !recentlyFailed(m, now)) || null;
}

// The smallest range holding both; `a` may be missing.
const hull = (a, b) => (a
  ? { from: a.from < b.from ? a.from : b.from, to: a.to > b.to ? a.to : b.to }
  : b);

// Once after an update, queue the history already fetched to be fetched again.
// A range already missed is taken in, and its pass starts over.
function queueRefetch(store, today) {
  const { fieldsVersion, backfill } = store.getSyncState();
  if (fieldsVersion >= FIELDS_VERSION) return;
  const from = backfill?.daily?.cursor;
  const patch = { fieldsVersion: FIELDS_VERSION };
  if (from && from <= today) {
    const missed = { ...backfill.missed };
    const names = Object.entries(REFETCH)
      .filter(([version]) => version > (fieldsVersion || 0)).flatMap(([, types]) => types);
    for (const name of names) {
      missed[name] = { ...hull(missed[name], { from, to: addDays(today, 1) }), refetch: true };
    }
    patch.backfill = { ...backfill, missed };
  }
  // One write, so that the version is never saved without the queue.
  store.setSyncState(patch);
}

// Ask again for one chunk of what was refused (all of it for ECG). A pass walks
// from the newest chunk to the oldest, one per step, so that a chunk refused for
// good does not hide the older ones. `at` is where the pass has got to and `left`
// what it found still refused; that is all the next day's pass asks for.
async function retryMissed(context, [name, entry]) {
  const { store, today, now } = context;
  const at = entry.at || entry.to;
  let from = name === 'ecg' ? entry.from : addDays(at, -CHUNK_DAYS);
  if (from < entry.from) from = entry.from;
  const range = { ...context, from, to: at };
  let refused;
  try {
    if (Object.hasOwn(EXTRAS, name)) {
      ({ refused } = await extra(name, { ...range, fetchers: context.health.createFetchers(context.accessToken) }));
    } else {
      const results = await dashboard(range);
      refused = !!results[name]?.error;
      if (name === 'hrv') rememberAlongside(store, results, { from, to: at, today });
    }
  } catch (error) {
    saveMissed(store, name, { ...entry, failed: now.toISOString() });
    throw error;
  }
  if (name !== 'ecg') rescore(store, addDays(from, -1), addDays(at, -1));
  const left = refused ? hull(entry.left, { from, to: at }) : entry.left;
  if (from > entry.from) {
    saveMissed(store, name, {
      from: entry.from, to: entry.to, at: from, ...(left && { left }), ...(entry.refetch && { refetch: true }),
    });
  } else saveMissed(store, name, left ? { ...left, tried: today } : null);
}

// 30 days of the gap left by time offline, newest first. What Google refuses of
// it is asked for again like any other refusal.
async function gapChunk(context, gap) {
  const { store, today, now, target } = context;
  const floor = gap.from > target ? gap.from : target;
  let from = addDays(gap.to, -CHUNK_DAYS);
  if (from < floor) from = floor;
  if (from >= gap.to) { store.setSyncState({ gap: null }); return; }
  try {
    const chunk = await dailyChunk({ ...context, from, to: gap.to, last: from === floor });
    remember(store, chunk.refused, { from, to: gap.to, today });
  } catch (error) {
    store.setSyncState({ gap: { ...gap, failed: now.toISOString() } });
    throw error;
  }
  rescore(store, addDays(from, -1), addDays(gap.to, -1));
  store.setSyncState({ gap: from > floor ? { from: gap.from, to: from } : null });
}

// The gap, if it can be worked on now.
function nextGap(store, { now }) {
  const { gap } = store.getSyncState();
  return gap && !recentlyFailed(gap, now) ? gap : null;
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
  queueRefetch(store, today);
  const stream = nextStream(streamStates(store, today), { target, today, now });
  const context = { store, accessToken, health, zone, now };
  const remaining = () => !!nextStream(streamStates(store, today), { target, today, now })
    || !!nextMissed(store, { today, now }) || !!nextGap(store, { now });
  // The gap is recent history, so it comes first.
  const gap = nextGap(store, { now });
  if (gap) {
    await gapChunk({ ...context, today, target }, gap);
    return { remaining: remaining() };
  }
  // Missed types come before a stream that failed recently, after all others.
  const missed = nextMissed(store, { today, now });
  if (missed && (!stream || recentlyFailed(stream, now))) {
    await retryMissed({ ...context, today }, missed);
    return { remaining: remaining() };
  }
  if (!stream) return { remaining: false, idle: true };

  const { name, cursor } = stream;
  const save = (state) => store.setSyncState({
    backfill: { ...store.getSyncState().backfill, [name]: state },
  });
  let from;
  let accepted;
  try {
    if (name === 'daily') {
      from = addDays(cursor, -CHUNK_DAYS);
      if (from < target) from = target;
      const chunk = await dailyChunk({ ...context, from, to: cursor, last: from === target });
      ({ accepted } = chunk);
      // A chunk refused as a whole is retried through the cursor instead.
      if (accepted) {
        remember(store, chunk.refused, { from, to: cursor, today });
        rescore(store, addDays(from, -1), addDays(cursor, -1));
      }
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
  return { remaining: remaining() };
}

module.exports = { backfillStep, backfillProgress, backfillTarget };
