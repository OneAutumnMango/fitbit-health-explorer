// scoring.js — gathers each score's inputs from the store, calls the pure
// formulas and saves one row per date:
// { date, recovery, sleep, load, trimp, hrvStatus, sri, fitnessAge, vo2, detail }
// A missing input gives null plus a reason, never a default value.
const { setImmediate: nextTurn } = require('timers/promises');
const formulas = require('./formulas');
const { computeBaselines, addDays } = require('./baselines');
const { dayBounds } = require('./dates');

const SCORE_VERSION = 3;
// The furthest a score looks back: HRV status uses 7 + 60 days.
const SCORE_REACH_DAYS = 66;
const RESTING_HR_MAX_AGE_DAYS = 30;
const LOAD_TAU = 100; // app estimate
const SRI_DAYS = 7;
const BATCH_DAYS = 14; // per transaction of a full rescore
const DAY_MINUTES = 1440;
const MINUTE = 60000;

const round1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const isPositive = (v) => Number.isFinite(v) && v > 0;
const datesFrom = (from, to) => {
  const dates = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  return dates;
};
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

// The `count` "noon to noon" days ending on `date`, oldest first: 1440 booleans
// (asleep) each, or null for a day whose window holds no non-nap session's
// larger part, so that the end of a night running past noon is not a day's data.
// Naps still count as asleep minutes. Every day is the 24 hours before local
// noon, so DST does not change its length.
function sleepDays(sessions, date, timeZone, boundsOf = dayBounds, count = SRI_DAYS) {
  const span = (x) => [Date.parse(x.start), Date.parse(x.end)];
  const spans = sessions.flatMap((s) => {
    const stages = s.stageTimeline?.length ? s.stageTimeline.filter((x) => x.type !== 'AWAKE') : [s];
    return stages.map(span);
  }).filter(([start, end]) => end > start);
  const nights = sessions.filter((s) => !s.nap).map(span);

  return datesFrom(addDays(date, 1 - count), date).map((day) => {
    const noon = Date.parse(boundsOf(day, timeZone)[1]) - 12 * 60 * MINUTE;
    const first = noon - DAY_MINUTES * MINUTE;
    const inWindow = ([start, end]) => Math.min(end, noon) - Math.max(start, first) > (end - start) / 2;
    if (!nights.some(inWindow)) return null;
    const asleep = new Array(DAY_MINUTES).fill(false);
    for (const [start, end] of spans) {
      const from = Math.max(0, Math.ceil((start - first) / MINUTE));
      const to = Math.min(DAY_MINUTES, Math.ceil((end - first) / MINUTE));
      for (let i = from; i < to; i++) asleep[i] = true;
    }
    return asleep;
  });
}

// Everything the scores of the dates in [from, to] read, loaded once.
function loadContext(store, from, to) {
  const settings = store.getSettings();
  const reach = Math.max(SCORE_REACH_DAYS, settings.baselineWindowDays || 0);
  const first = from && addDays(from, -reach);
  const metrics = new Map(store.getMetricsRange(first, to).map((m) => [m.date, m]));
  const sessions = new Map();
  for (const s of store.getSleepSessions(first, to && addDays(to, 1))) {
    if (!sessions.has(s.date)) sessions.set(s.date, []);
    sessions.get(s.date).push(s);
  }
  const timeZone = settings.timeZone || 'UTC';
  const bounds = new Map();
  const boundsOf = (date) => {
    if (!bounds.has(date)) bounds.set(date, dayBounds(date, timeZone));
    return bounds.get(date);
  };
  // The records of the dates [a, b] that exist, oldest first.
  const range = (a, b) => datesFrom(a, b).map((d) => metrics.get(d)).filter(Boolean);
  // The sliver of a store that computeBaselines reads.
  const cached = { getSettings: () => settings, getMetricsRange: range };
  return { store, settings, timeZone, metrics, sessions, boundsOf, range, cached };
}

function hrvStatusFor({ range }, date) {
  const hrv = (a, b) => range(addDays(date, a), addDays(date, b)).map((r) => r.hrv);
  return formulas.hrvStatus({ recent: hrv(-6, 0), baseline: hrv(-66, -7) });
}

function regularityFor({ sessions, timeZone, boundsOf }, date) {
  // One day either side: their sessions can reach into the first and last window.
  const nearby = datesFrom(addDays(date, -SRI_DAYS), addDays(date, 1)).flatMap((d) => sessions.get(d) || []);
  const days = sleepDays(nearby, date, timeZone, boundsOf);
  return { value: formulas.sleepRegularity(days), daysWithData: days.filter(Boolean).length };
}

function loadFor({ store, settings, boundsOf, range }, date) {
  const resting = range(addDays(date, -RESTING_HR_MAX_AGE_DAYS), date)
    .filter((r) => isPositive(r.restingHr)).at(-1);
  const age = Number(settings.profile?.age);
  const manual = isPositive(settings.maxHeartRate) ? settings.maxHeartRate : null;
  const maxHr = manual ?? formulas.tanakaMaxHr(age);
  const sex = settings.sex ?? null;
  const minutes = store.getHrMinutes(...boundsOf(date)).map((m) => m.avg);
  const restingHr = resting?.restingHr ?? null;

  const missing = [
    !sex && 'sex', restingHr == null && 'restingHr', maxHr == null && 'maxHr', !minutes.length && 'heartRate',
  ].filter(Boolean);
  const trimp = formulas.trimp({ minutes, restingHr, maxHr, sex });
  return {
    value: formulas.loadGauge(trimp, LOAD_TAU),
    trimp: round1(trimp),
    minutes: minutes.length,
    restingHr,
    restingHrDate: resting?.date ?? null,
    maxHr: round1(maxHr),
    maxHrSource: manual != null ? 'setting' : maxHr != null ? 'age' : null,
    sex,
    tau: LOAD_TAU,
    missing,
  };
}

function fitnessFor({ settings, range }, date) {
  const readings = range(addDays(date, -6), date).map((r) => r.restingHr).filter(isPositive);
  const restingHr = median(readings);
  const ageValue = Number(settings.profile?.age);
  const age = isPositive(ageValue) ? ageValue : null;
  const sex = settings.sex ?? null;
  const waistCm = settings.waistCm ?? null;
  const pa = formulas.paIndex({
    frequency: settings.paFrequency, duration: settings.paDuration, intensity: settings.paIntensity,
  });
  const missing = [
    !sex && 'sex', waistCm == null && 'waist', pa == null && 'activity', age == null && 'age',
    restingHr == null && 'restingHr',
  ].filter(Boolean);
  const vo2 = formulas.vo2Peak({ sex, age, pa, waistCm, restingHr });
  const value = formulas.fitnessAge(vo2, sex);
  const range95 = formulas.fitnessAgeRange(vo2, sex);
  return {
    value: value == null ? null : Math.round(value),
    range: range95 && { low: Math.round(range95.low), high: Math.round(range95.high) },
    vo2: round1(vo2),
    vo2Range: vo2 == null ? null : (({ low, high }) => ({ low: round1(low), high: round1(high) }))(formulas.vo2Range(vo2, sex)),
    restingHr,
    restingHrDays: readings.length,
    age,
    sex,
    waistCm,
    pa,
    missing,
  };
}

// Compute and save one date. Returns the saved row.
function scoreDate(context, date) {
  const { store, settings, metrics, cached } = context;
  const record = metrics.get(date) || { date };

  const baselines = computeBaselines(cached, { asOfDate: date });
  const recovery = formulas.recoveryScore({
    record, baselines, weights: settings.scoreWeights?.recovery,
  });
  const regularity = regularityFor(context, date);
  const sleepInputs = {
    asleepMin: record.sleepAsleepMin ?? null,
    inBedMin: record.sleepDurationMin ?? null,
    needMin: settings.sleepNeedBaseMinutes,
    sri: regularity.value,
  };
  const sleep = { ...formulas.sleepScore(sleepInputs), ...sleepInputs, sri: round1(regularity.value) };
  const hrvStatus = hrvStatusFor(context, date);
  const load = loadFor(context, date);
  const fitnessAge = fitnessFor(context, date);
  const sri = { value: round1(regularity.value), daysWithData: regularity.daysWithData };

  return store.saveScores(date, {
    recovery: recovery.value,
    sleep: sleep.value,
    load: load.value,
    trimp: load.trimp,
    hrvStatus: hrvStatus.status,
    sri: sri.value,
    fitnessAge: fitnessAge.value,
    vo2: fitnessAge.vo2,
    detail: { recovery, sleep, hrvStatus, sri, load, fitnessAge },
  });
}

const hasHeartRate = ({ store, boundsOf }, date) => store.getHrMinutes(...boundsOf(date)).length > 0;

// Compute and save one date, if it has daily metrics or heart rate.
function computeAndSaveScores(store, date) {
  const context = loadContext(store, date, date);
  if (!context.metrics.has(date) && !hasHeartRate(context, date)) return null;
  return scoreDate(context, date);
}

// The dates in [from, to] that have daily metrics or heart rate, oldest first.
// Heart rate can be stored before the day has any metrics.
function datesToScore(context, from, to) {
  const { store, metrics } = context;
  const span = store.hrSpan();
  const known = [...metrics.keys()].filter((d) => (!from || d >= from) && (!to || d <= to));
  if (!span) return known.sort();
  // A day either side of the UTC dates covers every time zone.
  let first = addDays(span.first.slice(0, 10), -1);
  let last = addDays(span.last.slice(0, 10), 1);
  if (from && from > first) first = from;
  if (to && to < last) last = to;
  const extra = datesFrom(first, last).filter((d) => !metrics.has(d) && hasHeartRate(context, d));
  return [...known, ...extra].sort();
}

// Compute and save the scores of [from, to] (both optional), in one
// transaction: a commit per day would block the server far longer.
function recomputeRange(store, from, to) {
  const context = loadContext(store, from, to);
  let n = 0;
  store._transaction(() => {
    for (const date of datesToScore(context, from, to)) {
      scoreDate(context, date);
      n++;
    }
  });
  return n;
}

function recomputeAll(store) {
  return recomputeRange(store);
}

// First and last date that can have a score, or null.
function dataSpan(store) {
  const daily = store.dateSpan('daily');
  const hr = store.hrSpan();
  // A day either side of the UTC dates covers every time zone.
  const dates = [
    daily.first, daily.last, hr && addDays(hr.first.slice(0, 10), -1), hr && addDays(hr.last.slice(0, 10), 1),
  ].filter(Boolean).sort();
  return dates.length ? { first: dates[0], last: dates.at(-1) } : null;
}

const jobs = new WeakMap(); // store -> the full rescore in progress

// Newest first, one transaction per batch, letting requests, syncs and backfill
// steps run between batches. Each batch reads the store afresh.
async function rescoreBatches(store, job) {
  try {
    do {
      job.again = false;
      await nextTurn();
      const span = dataSpan(store);
      for (let to = span?.last; span && to >= span.first && !job.again; to = addDays(to, -BATCH_DAYS)) {
        const from = addDays(to, 1 - BATCH_DAYS);
        recomputeRange(store, from > span.first ? from : span.first, to);
        await nextTurn();
      }
    } while (job.again);
    store.setSetting('scoreVersion', SCORE_VERSION);
  } finally {
    jobs.delete(store);
  }
}

// Recompute everything. The version is cleared before this returns and set only
// when every batch is done, so that after a failure or crash the next start
// tries again. A call during a rescore makes that one start over.
function rescoreAll(store) {
  store.setSetting('scoreVersion', undefined);
  let job = jobs.get(store);
  if (job) job.again = true;
  else {
    job = { again: false };
    jobs.set(store, job);
    job.done = rescoreBatches(store, job);
  }
  return job.done;
}

// Rescore everything once when the stored rows were made by older formulas.
async function ensureScoreVersion(store) {
  if (store.getSetting('scoreVersion') === SCORE_VERSION) return false;
  await rescoreAll(store);
  return true;
}

module.exports = {
  computeAndSaveScores, recomputeRange, recomputeAll, ensureScoreVersion, rescoreAll, sleepDays,
  SCORE_REACH_DAYS, SCORE_VERSION,
};
