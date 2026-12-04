const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DataStore } = require('../../src/store/db');
const { addDays, computeBaselines } = require('../../src/core/baselines');
const formulas = require('../../src/core/formulas');
const {
  computeAndSaveScores, recomputeRange, recomputeAll, ensureScoreVersion, rescoreAll, sleepDays, SCORE_REACH_DAYS, SCORE_VERSION,
} = require('../../src/core/scoring');

function freshStore() {
  return new DataStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-score-')) }).init();
}
const DATE = '2026-06-22';
const minutes = (date, from, count, avg) => Array.from({ length: count }, (_, i) => ({
  minute: new Date(Date.parse(`${date}T${from}:00Z`) + i * 60000).toISOString().replace(/:00\.000Z$/, 'Z'),
  avg, min: avg, max: avg, n: 1,
}));
const night = (date, start = '23:00', end = '07:00') => ({
  start: `${addDays(date, -1)}T${start}:00Z`, end: `${date}T${end}:00Z`, nap: false, stageTimeline: [],
});

test('baselines carry ln(HRV) statistics', () => {
  const s = freshStore();
  s.upsertDailyMetric(addDays(DATE, -2), { hrv: 20 });
  s.upsertDailyMetric(addDays(DATE, -1), { hrv: 80 });
  const { lnHrv } = computeBaselines(s, { asOfDate: DATE }).metrics;
  assert.equal(lnHrv.n, 2);
  assert.ok(Math.abs(lnHrv.mean - Math.log(40)) < 1e-9);
});

test('a day without inputs gets a row of nulls with reasons', () => {
  const s = freshStore();
  s.upsertDailyMetric(DATE, { steps: 100 });
  const row = computeAndSaveScores(s, DATE);
  for (const key of ['recovery', 'sleep', 'load', 'trimp', 'hrvStatus', 'sri', 'fitnessAge', 'vo2']) {
    assert.equal(row[key], null, key);
  }
  assert.deepEqual(row.detail.load.missing, ['sex', 'restingHr', 'maxHr', 'heartRate']);
  assert.deepEqual(row.detail.fitnessAge.missing, ['sex', 'waist', 'activity', 'age', 'restingHr']);
  assert.ok(row.detail.sleep.reason && row.detail.recovery.reason && row.detail.hrvStatus.reason);
  assert.deepEqual(s.getScores(DATE), row);
  assert.equal(computeAndSaveScores(s, '2026-01-01'), null);
});

test('scores every input of a full day', () => {
  const s = freshStore();
  s.setSetting('timeZone', 'UTC');
  s.setSetting('profile', { age: 40 });
  s.updateSettings({ sex: 'male', waistCm: 85, paFrequency: 2, paDuration: 1.5, paIntensity: 5 });
  // 60 baseline days at 40-44 ms, then a week at 60 ms.
  for (let i = 66; i >= 7; i--) s.upsertDailyMetric(addDays(DATE, -i), { hrv: 40 + (i % 5), restingHr: 60 + (i % 3) });
  for (let i = 6; i >= 0; i--) {
    const date = addDays(DATE, -i);
    s.upsertDailyMetric(date, { hrv: 60, restingHr: 60, sleepAsleepMin: 480, sleepDurationMin: 500 });
    s.upsertSleepSessions([night(date)], 'UTC');
  }
  s.upsertHrMinutes(minutes(DATE, '12:00', 30, 150));
  const row = computeAndSaveScores(s, DATE);

  assert.equal(row.hrvStatus, 'above');
  assert.equal(row.detail.hrvStatus.mean7Ms, 60);
  assert.ok(row.recovery > 50);
  // Identical nights: perfectly regular, full duration and efficiency.
  assert.equal(row.sri, 100);
  assert.equal(row.sleep, 100);
  // Max heart rate from age: 208 - 0.7 * 40 = 180.
  const trimp = formulas.trimp({ minutes: Array(30).fill(150), restingHr: 60, maxHr: 180, sex: 'male' });
  assert.equal(row.trimp, Math.round(trimp * 10) / 10);
  assert.equal(row.load, formulas.loadGauge(trimp));
  assert.equal(row.detail.load.maxHrSource, 'age');
  const vo2 = formulas.vo2Peak({ sex: 'male', age: 40, pa: 15, waistCm: 85, restingHr: 60 });
  assert.equal(row.vo2, Math.round(vo2 * 10) / 10);
  assert.equal(row.fitnessAge, Math.round(formulas.fitnessAge(vo2, 'male')));
  assert.ok(row.detail.fitnessAge.range.low <= row.fitnessAge);

  s.setSetting('maxHeartRate', 200);
  const manual = computeAndSaveScores(s, DATE);
  assert.equal(manual.detail.load.maxHr, 200);
  assert.equal(manual.detail.load.maxHrSource, 'setting');
  assert.ok(manual.trimp < row.trimp);
});

test('load uses the local day and a resting heart rate at most 30 days old', () => {
  const s = freshStore();
  s.setSetting('timeZone', 'Pacific/Auckland'); // UTC+12 in June
  s.setSetting('profile', { age: 40 });
  s.setSetting('sex', 'female');
  s.upsertDailyMetric(addDays(DATE, -30), { restingHr: 60 });
  s.upsertDailyMetric(DATE, { steps: 1 });
  s.upsertHrMinutes([...minutes(addDays(DATE, -1), '12:00', 5, 150), ...minutes(DATE, '12:00', 7, 150)]);
  const row = computeAndSaveScores(s, DATE);
  assert.equal(row.detail.load.minutes, 5);
  assert.equal(row.detail.load.restingHr, 60);
  assert.equal(row.detail.load.restingHrDate, addDays(DATE, -30));
  s.upsertDailyMetric(addDays(DATE, -30), { restingHr: null });
  s.upsertDailyMetric(addDays(DATE, -31), { restingHr: 60 });
  assert.equal(computeAndSaveScores(s, DATE).load, null);
});

test('fitness age takes the median resting heart rate of the last 7 days', () => {
  const s = freshStore();
  [[7, 200], [6, 50], [3, 52], [0, 90]].forEach(([ago, hr]) => s.upsertDailyMetric(addDays(DATE, -ago), { restingHr: hr }));
  assert.equal(computeAndSaveScores(s, DATE).detail.fitnessAge.restingHr, 52);
});

test('sleep days run noon to noon, keep one length across DST and skip days without a wake', () => {
  // Clocks go forward in London on 2026-03-29 and back on 2026-10-25.
  for (const date of ['2026-04-01', '2026-10-28']) {
    const sessions = [];
    for (let i = 0; i < 7; i++) if (i !== 2) sessions.push({ ...night(addDays(date, -i)), date: addDays(date, -i) });
    const days = sleepDays(sessions, date, 'Europe/London');
    assert.equal(days.length, 7);
    assert.equal(days.filter(Boolean).length, 6);
    assert.equal(days[4], null);
    assert.deepEqual([...new Set(days.filter(Boolean).map((d) => d.length))], [1440]);
  }
});

test('sleep minutes: awake stages are not asleep, a session without stages is', () => {
  const at = (clock) => `${DATE}T${clock}:00Z`;
  const staged = {
    date: DATE, start: at('01:00'), end: at('02:00'),
    stageTimeline: [{ type: 'LIGHT', start: at('01:00'), end: at('01:30') }, { type: 'AWAKE', start: at('01:30'), end: at('02:00') }],
  };
  const plain = { date: DATE, start: at('03:00'), end: at('04:00'), stageTimeline: [] };
  const day = sleepDays([staged, plain], DATE, 'UTC').at(-1);
  assert.equal(day.filter(Boolean).length, 90);
  assert.equal(day.indexOf(true), 13 * 60); // minutes after the previous noon
});

test('sleep regularity days need a non-nap sleep, and naps still count as asleep', () => {
  const at = (date, clock) => `${date}T${clock}:00Z`;
  const nap = (date) => ({ date, start: at(date, '14:00'), end: at(date, '15:00'), nap: true, stageTimeline: [] });
  const previous = addDays(DATE, -1);
  // A nap alone gives no day.
  assert.deepEqual(sleepDays([nap(previous)], DATE, 'UTC').filter(Boolean), []);
  // A night from 13:00 to 20:00 lies in the next day's window, though it ends on the date before.
  const late = { date: previous, start: at(previous, '13:00'), end: at(previous, '20:00'), nap: false, stageTimeline: [] };
  const days = sleepDays([late, nap(previous)], DATE, 'UTC');
  assert.deepEqual(days.map(Boolean), [false, false, false, false, false, false, true]);
  assert.equal(days.at(-1).filter(Boolean).length, 7 * 60); // the nap is inside the night
  const both = sleepDays([{ ...late, start: at(previous, '16:00') }, nap(previous)], DATE, 'UTC');
  assert.equal(both.at(-1).filter(Boolean).length, 5 * 60);
});

test('a rescore of years yields between batches and finishes with every date', async () => {
  const s = freshStore();
  for (let i = 0; i < 100; i++) s.upsertDailyMetric(addDays(DATE, -i), { steps: 1 });
  s.setSetting('scoreVersion', 1);
  let between = 0;
  let done = false;
  const tick = () => { if (done) return; between++; assert.equal(s.getSetting('scoreVersion'), undefined); setImmediate(tick); };
  const run = rescoreAll(s);
  setImmediate(tick);
  await run;
  done = true;
  assert.ok(between >= 3, `yielded ${between} times`);
  assert.equal(s.getScoresRange().length, 100);
  assert.equal(s.getSetting('scoreVersion'), SCORE_VERSION);
});

test('a rescore asked for during a rescore starts over, so no row keeps old settings', async () => {
  const s = freshStore();
  for (let i = 0; i < 100; i++) s.upsertDailyMetric(addDays(DATE, -i), { steps: 1 });
  const first = rescoreAll(s);
  await new Promise((r) => setImmediate(() => setImmediate(() => setImmediate(r))));
  s.updateSettings({ sleepNeedBaseMinutes: 600 });
  const second = rescoreAll(s);
  await Promise.all([first, second]);
  assert.deepEqual([...new Set(s.getScoresRange().map((r) => r.detail.sleep.needMin))], [600]);
  assert.equal(s.getSetting('scoreVersion'), SCORE_VERSION);
});

test('a rescore that fails is retried at the next start', async () => {
  const s = freshStore();
  s.upsertDailyMetric(DATE, { steps: 1 });
  await ensureScoreVersion(s);
  const save = s.saveScores;
  s.saveScores = () => { throw new Error('disk full'); };
  await assert.rejects(rescoreAll(s), /disk full/);
  s.saveScores = save;
  assert.equal(await ensureScoreVersion(s), true);
});

test('recompute covers the range only and includes days that have only heart rate', () => {
  const s = freshStore();
  s.upsertDailyMetric('2026-06-01', { steps: 1 });
  s.upsertDailyMetric('2026-06-10', { steps: 1 });
  s.upsertHrMinutes(minutes('2026-06-05', '10:00', 2, 100));
  assert.equal(recomputeRange(s, '2026-06-02', '2026-06-30'), 2);
  assert.deepEqual(s.getScoresRange().map((r) => r.date), ['2026-06-05', '2026-06-10']);
  assert.equal(recomputeAll(s), 3);
  assert.equal(SCORE_REACH_DAYS, 66);
});

test('an old score version is recomputed once', async () => {
  const s = freshStore();
  s.upsertDailyMetric(DATE, { steps: 1 });
  s.saveScores(DATE, { recovery: 72, strain: 8.4, readiness: 60, bioAge: 30 });
  assert.equal(await ensureScoreVersion(s), true);
  assert.equal(s.getSetting('scoreVersion'), SCORE_VERSION);
  assert.deepEqual(Object.keys(s.getScores(DATE)).sort(),
    ['date', 'detail', 'fitnessAge', 'hrvStatus', 'load', 'recovery', 'sleep', 'sri', 'trimp', 'vo2']);
  s.saveScores(DATE, { recovery: 1 });
  assert.equal(await ensureScoreVersion(s), false);
  assert.equal(s.getScores(DATE).recovery, 1);
});

test('three years with minute heart rate recompute in under 60 s', () => {
  const s = freshStore();
  s.setSetting('timeZone', 'Europe/London');
  s.setSetting('profile', { age: 40 });
  s.updateSettings({ sex: 'male', waistCm: 85, paFrequency: 2, paDuration: 1.5, paIntensity: 5 });
  const days = {};
  const sessions = [];
  const count = 3 * 365;
  for (let i = 0; i < count; i++) {
    const date = addDays('2023-07-01', i);
    days[date] = { hrv: 40 + (i % 9), restingHr: 58 + (i % 5), respiratoryRate: 15 + (i % 3), sleepAsleepMin: 400 + (i % 60), sleepDurationMin: 470 };
    sessions.push(night(date));
    s.upsertHrMinutes(minutes(date, '00:00', 1440, 60 + (i % 90)));
  }
  s.upsertManyDailyMetrics(days);
  s.upsertSleepSessions(sessions, 'Europe/London');
  const start = Date.now();
  assert.ok(recomputeAll(s) >= count);
  const seconds = (Date.now() - start) / 1000;
  console.log(`recomputed ${count} days in ${seconds.toFixed(1)} s`);
  assert.ok(seconds < 60);
});

test('a night running past noon does not give the next day data', () => {
  const previous = addDays(DATE, -1);
  const long = {
    date: previous, nap: false, stageTimeline: [], start: `${addDays(DATE, -2)}T23:00:00Z`, end: `${previous}T13:00:00Z`,
  };
  const days = sleepDays([long], DATE, 'UTC');
  assert.deepEqual(days.map(Boolean), [false, false, false, false, false, true, false]);
  assert.equal(SCORE_VERSION, 3);
});

test('the VO2peak estimate carries its range', () => {
  const s = freshStore();
  s.setSetting('profile', { age: 40 });
  s.updateSettings({ sex: 'male', waistCm: 85, paFrequency: 2, paDuration: 1.5, paIntensity: 5 });
  s.upsertDailyMetric(DATE, { restingHr: 60 });
  const fit = computeAndSaveScores(s, DATE).detail.fitnessAge;
  assert.equal(fit.vo2Range.low, Math.round((fit.vo2 - 5.7) * 10) / 10);
  assert.equal(fit.vo2Range.high, Math.round((fit.vo2 + 5.7) * 10) / 10);
});
