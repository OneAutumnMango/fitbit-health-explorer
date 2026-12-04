const { test } = require('node:test');
const assert = require('node:assert');
const { periodTrends, weekdayStats } = require('../../src/core/long-term');
const { addDays } = require('../../src/core/baselines');

const TREND = ['steps', 'asleepMin', 'restingHr', 'hrv', 'azm', 'load', 'weight'];
const WEEKDAY = ['steps', 'asleepMin', 'restingHr', 'hrv', 'azm', 'load', 'bedtime', 'wake', 'efficiency', 'sleepScore', 'recovery'];
// `n` rows on consecutive dates from `from`, all with the same fields.
const run = (from, n, fields) => Array.from({ length: n }, (_, i) => ({ date: addDays(from, i), ...fields }));
const trends = (rows, end = '2026-06-30', today = '2027-01-01') => periodTrends(rows, { end, today });
const stats = (rows, end = '2026-06-28', today = '2027-01-01') => weekdayStats(rows, { end, today });
const on = (list, day) => list.find((w) => w.weekday === day);

test('26 ISO weeks and 12 months, oldest first, ending with those of `end`', () => {
  const { weeks, months } = trends([], '2026-06-30'); // a Tuesday
  assert.equal(weeks.length, 26);
  assert.equal(weeks.at(-1).start, '2026-06-29');
  assert.equal(weeks[0].start, '2026-01-05');
  assert.equal(months.length, 12);
  assert.equal(months[0].month, '2025-07');
  assert.equal(months.at(-1).month, '2026-06');
  assert.deepEqual(Object.keys(weeks[0].values), TREND);
  assert.equal(weeks[0].values.steps, null);
  assert.equal(weeks[0].counts.steps, 0);
  // A Sunday belongs to the week of the Monday before it.
  assert.equal(trends([], '2026-06-28').weeks.at(-1).start, '2026-06-22');
});

test('a week needs 3 values', () => {
  const two = trends(run('2026-06-22', 2, { steps: 10 })).weeks.at(-2);
  assert.deepEqual([two.values.steps, two.counts.steps], [null, 2]);
  const three = trends([...run('2026-06-22', 2, { steps: 10 }), { date: '2026-06-28', steps: 40 }]).weeks.at(-2);
  assert.deepEqual([three.values.steps, three.counts.steps], [20, 3]);
});

test('a month needs 5 values; a missing value is not zero', () => {
  const four = trends([...run('2026-06-01', 4, { hrv: 30 }), { date: '2026-06-10', hrv: null }]).months.at(-1);
  assert.deepEqual([four.values.hrv, four.counts.hrv], [null, 4]);
  const five = trends(run('2026-06-01', 5, { hrv: 30 })).months.at(-1);
  assert.deepEqual([five.values.hrv, five.counts.hrv, five.values.steps], [30, 5, null]);
});

test('monthChange compares the month of `end` with the one before', () => {
  const { monthChange } = trends([...run('2026-05-27', 5, { weight: 80, steps: 5 }), ...run('2026-06-01', 5, { weight: 78 })]);
  assert.deepEqual(monthChange.weight, { current: 78, previous: 80, difference: -2 });
  assert.deepEqual(monthChange.steps, { current: null, previous: 5, difference: null });
  assert.deepEqual(Object.keys(monthChange), TREND);
});

test('weekdays run Monday to Sunday and need 4 values', () => {
  const mondays = ['2026-06-01', '2026-06-08', '2026-06-15', '2026-06-22'].map((date) => ({ date, steps: 8, weight: 70 }));
  const three = stats(mondays.slice(1));
  assert.deepEqual(three.map((w) => w.weekday), [1, 2, 3, 4, 5, 6, 0]);
  assert.deepEqual(Object.keys(three[0].values), WEEKDAY);
  assert.deepEqual([on(three, 1).values.steps, on(three, 1).counts.steps], [null, 3]);
  const four = stats(mondays);
  assert.deepEqual([on(four, 1).values.steps, on(four, 1).counts.steps], [8, 4]);
});

test('weekdays read only the 84 days ending on `end`', () => {
  const rows = ['2026-04-05', '2026-04-06', '2026-06-28', '2026-06-29'].map((date) => ({ date, steps: 1 }));
  const list = stats(rows);
  assert.equal(list.reduce((n, w) => n + w.counts.steps, 0), 2);
  assert.equal(on(list, 1).counts.steps, 1);
});

test('bedtime and wake are averaged around midnight', () => {
  const rows = [1410, 1410, 30, 30].map((t, i) => ({ date: addDays('2026-06-01', 7 * i), bedtime: t, wake: t }));
  const monday = on(stats(rows), 1);
  assert.deepEqual([monday.values.bedtime, monday.values.wake], [0, 0]);
});

test('today has no steps, azm or load, but keeps the rest', () => {
  const rows = run('2026-06-26', 3, { steps: 10, azm: 5, load: 3, restingHr: 60 });
  const week = trends(rows, '2026-06-28', '2026-06-28').weeks.at(-1);
  assert.deepEqual(['steps', 'azm', 'load', 'restingHr'].map((k) => week.counts[k]), [2, 2, 2, 3]);
  const sunday = on(stats(rows, '2026-06-28', '2026-06-28'), 0);
  assert.deepEqual([sunday.counts.steps, sunday.counts.restingHr], [0, 1]);
});

test('nothing after `end` is read, and no `end` gives empty lists', () => {
  const rows = run('2026-06-08', 14, { steps: 9 });
  assert.deepEqual(trends(rows, '2026-06-10'), trends(rows.slice(0, 3), '2026-06-10'));
  assert.deepEqual(stats(rows, '2026-06-10'), stats(rows.slice(0, 3), '2026-06-10'));
  assert.deepEqual(periodTrends([], { end: null, today: '2026-06-10' }), { weeks: [], months: [], monthChange: {} });
  assert.deepEqual(weekdayStats([], { end: null, today: '2026-06-10' }), []);
});
