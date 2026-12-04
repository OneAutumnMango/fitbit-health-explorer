const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { compare } = require('../../src/core/compare');
const { addDays } = require('../../src/core/baselines');
const { getCachedInsights } = require('../../src/core/insights');
const { DataStore } = require('../../src/store/db');

const DATE = '2026-03-03'; // the window crosses a month end
const NEED = 480;
const SLEEP_HEADLINE = 'You slept 1h below your sleep need.';
const HR_HEADLINE = 'Resting heart rate is 4 bpm above your 7-day average.';

// A record `n` days before DATE.
const ago = (n, fields) => ({ date: addDays(DATE, -n), ...fields });
const daysBefore = (count, fields) => Array.from({ length: count }, (_, i) => ago(i + 1, fields));
const headline = (records, needMin = NEED) => compare(records, DATE, needMin).headline;
const hrCase = (days, now, before = 60) => [...daysBefore(days, { restingHr: before }), ago(0, { restingHr: now })];

test('compares steps, time asleep and resting heart rate with the mean before the day', () => {
  const result = compare([
    ago(3, { steps: 3000, sleepAsleepMin: 400, restingHr: 58 }),
    ago(2, { steps: 4000, sleepAsleepMin: 420, restingHr: 60 }),
    ago(1, { steps: 5000, sleepAsleepMin: 440, restingHr: 62 }),
    ago(0, { steps: 9000, sleepAsleepMin: 450, restingHr: 61 }),
  ], DATE, NEED);
  assert.deepEqual(result, {
    date: DATE,
    steps: { current: 9000, average: 4000, difference: 5000, count: 3 },
    sleep: { current: 450, average: 420, difference: 30, count: 3 },
    restingHr: { current: 61, average: 60, difference: 1, count: 3 },
    headline: null,
  });
});

test('two days of data give no average, three do', () => {
  const two = compare([...daysBefore(2, { steps: 100 }), ago(0, { steps: 200 })], DATE, NEED);
  assert.deepEqual(two.steps, { current: 200, average: null, difference: null, count: 2 });
  assert.equal(compare(daysBefore(3, { steps: 100 }), DATE, NEED).steps.average, 100);
});

test('the window is the 7 calendar days before the date: 7 back counts, 8 back and later do not', () => {
  const records = [
    ago(8, { steps: 80000 }), ago(7, { steps: 700 }), ago(2, { steps: 200 }), ago(1, { steps: 300 }),
    ago(0, { steps: 10 }), ago(-1, { steps: 90000 }),
  ];
  assert.deepEqual(compare(records, DATE, NEED).steps, { current: 10, average: 400, difference: -390, count: 3 });
});

test('a missing value is not counted, and zero is a value', () => {
  const records = [
    ago(4, { steps: null }), ago(3, { steps: 0 }), ago(2, { steps: 0 }), ago(1, { steps: 300 }),
    ago(0, { steps: 0 }),
  ];
  const result = compare(records, DATE, NEED);
  assert.deepEqual(result.steps, { current: 0, average: 100, difference: -100, count: 3 });
  assert.deepEqual(result.sleep, { current: null, average: null, difference: null, count: 0 });
});

test('no record for the date gives no current values and no headline', () => {
  const result = compare(daysBefore(5, { steps: 100, sleepAsleepMin: 100, restingHr: 90 }), DATE, NEED);
  for (const key of ['steps', 'sleep', 'restingHr']) {
    assert.equal(result[key].current, null);
    assert.equal(result[key].difference, null);
    assert.equal(result[key].count, 5);
  }
  assert.equal(result.headline, null);
});

test('sleep 60 minutes or more under the need is the headline, 59 is not', () => {
  assert.equal(headline([ago(0, { sleepAsleepMin: 420 })]), SLEEP_HEADLINE);
  assert.equal(headline([ago(0, { sleepAsleepMin: 421 })]), null);
  assert.equal(headline([ago(0, { sleepAsleepMin: 400 })], 459), null);
});

test('the sleep headline writes hours with and without minutes', () => {
  assert.equal(headline([ago(0, { sleepAsleepMin: 405 })]), 'You slept 1h 15m below your sleep need.');
  assert.equal(headline([ago(0, { sleepAsleepMin: 360 })]), 'You slept 2h below your sleep need.');
  assert.equal(headline([ago(0, { sleepAsleepMin: 0 })]), 'You slept 8h below your sleep need.');
  assert.equal(headline([ago(0, { sleepAsleepMin: 359.6 })]), 'You slept 2h below your sleep need.');
});

test('resting heart rate 4 bpm above a 4-day average is the headline', () => {
  assert.equal(headline(hrCase(4, 64)), HR_HEADLINE);
  assert.equal(headline(hrCase(4, 64.1, 60.1)), HR_HEADLINE); // not lost to floating point
  assert.equal(headline(hrCase(7, 66.5)), 'Resting heart rate is 6.5 bpm above your 7-day average.');
});

test('3 days of resting heart rate, or 3.9 bpm, or a drop give no headline', () => {
  assert.equal(headline(hrCase(3, 64)), null);
  assert.equal(headline(hrCase(4, 63.9)), null);
  assert.equal(headline(hrCase(4, 56)), null);
});

test('the sleep headline comes before the resting heart rate one', () => {
  const records = [...daysBefore(4, { restingHr: 60 }), ago(0, { restingHr: 70, sleepAsleepMin: 420 })];
  assert.equal(headline(records), SLEEP_HEADLINE);
});

function freshStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-compare-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new DataStore({ dir }).init();
}

test('the insights compare the newest stored day using the sleep need setting', (t) => {
  const store = freshStore(t);
  for (let i = 0; i < 4; i++) store.upsertDailyMetric(addDays(DATE, -i), { steps: 1000, sleepAsleepMin: 420 });
  store.updateSettings({ sleepNeedBaseMinutes: 495 });
  const { compare: result } = getCachedInsights(store, { days: 1 }); // the range does not cut the window
  assert.equal(result.date, DATE);
  assert.equal(result.steps.count, 3);
  assert.equal(result.headline, 'You slept 1h 15m below your sleep need.');
});

test('the insights have a null compare without a dashboard', (t) => {
  const store = freshStore(t);
  const now = new Date('2026-03-03T12:00:00Z');
  store.upsertIrn([{ id: 'n', start: '2026-03-02T00:00:00Z', end: null, windows: [] }]);
  const insights = getCachedInsights(store, { now });
  assert.equal(insights.dashboard, null);
  assert.equal(insights.compare, null);
});

// A stored sleep session ending `n` days before DATE.
const session = (n, hour, nap) => ({
  start: `${addDays(DATE, -n)}T${hour}:00:00Z`, end: `${addDays(DATE, -n)}T${hour}:40:00Z`, nap,
});

test('a date with only naps has no sleep in the comparison, as the day or in the window', (t) => {
  const store = freshStore(t);
  for (let i = 0; i < 6; i++) store.upsertDailyMetric(addDays(DATE, -i), { steps: 1000, sleepAsleepMin: 420 });
  for (const i of [0, 1]) store.upsertDailyMetric(addDays(DATE, -i), { sleepAsleepMin: 35 });
  store.upsertSleepSessions([
    session(0, '14', true), session(1, '14', true),
    session(2, '03', false), session(2, '14', true), // a night and a nap: still a night
  ], 'UTC');
  const { compare: result } = getCachedInsights(store, { timeZone: 'UTC' });
  assert.deepEqual(result.sleep, { current: null, average: 420, difference: null, count: 4 });
  assert.equal(result.steps.current, 1000);
  assert.equal(result.headline, null);
});

test('the compared day is the newest with steps, sleep or resting heart rate', (t) => {
  for (const fields of [{ steps: 0 }, { sleepAsleepMin: 400 }, { restingHr: 60 }]) {
    const store = freshStore(t);
    store.upsertDailyMetric(addDays(DATE, -2), fields);
    store.upsertDailyMetric(addDays(DATE, -1), { bodyFatPct: 20 });
    store.upsertDailyMetric(DATE, { vo2MaxDevice: 40 });
    for (const date of [undefined, DATE]) {
      assert.equal(getCachedInsights(store, { date, timeZone: 'UTC' }).compare.date, addDays(DATE, -2));
    }
  }
});

test('without steps, sleep or resting heart rate there is nothing to compare', (t) => {
  const store = freshStore(t);
  store.upsertDailyMetric(DATE, { bodyFatPct: 20 });
  assert.equal(getCachedInsights(store).compare, null);
});
