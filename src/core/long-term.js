// long-term.js — weekly, monthly and day-of-week averages of daily rows:
// { date, steps, asleepMin, restingHr, hrv, azm, load, weight, bedtime, wake,
//   efficiency, sleepScore, recovery }. A missing value is not counted.
const { circularMean, weekday } = require('./clock');
const { addDays } = require('./baselines');

const TREND_METRICS = ['steps', 'asleepMin', 'restingHr', 'hrv', 'azm', 'load', 'weight'];
const WEEKDAY_METRICS = [
  'steps', 'asleepMin', 'restingHr', 'hrv', 'azm', 'load', 'bedtime', 'wake', 'efficiency', 'sleepScore', 'recovery',
];
const CLOCK_METRICS = new Set(['bedtime', 'wake']); // minutes after midnight
const UNFINISHED = new Set(['steps', 'azm', 'load']); // totals still growing today
const WEEKS = 26;
const MONTHS = 12;
const WEEKDAY_DAYS = 84;
const WEEK_MIN = 3;
const MONTH_MIN = 5;
const WEEKDAY_MIN = 4;
const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];

const mondayOf = (date) => addDays(date, -((weekday(date) + 6) % 7));

// The 'YYYY-MM' of the `count` months ending with that of `date`, oldest first.
function monthsEnding(date, count) {
  const [year, month] = date.split('-').map(Number);
  return Array.from({ length: count }, (_, i) => (
    new Date(Date.UTC(year, month - count + i, 1)).toISOString().slice(0, 7)));
}

// The values and counts of each metric; fewer than `min` values give null.
function summarise(rows, metrics, min, today) {
  const values = {};
  const counts = {};
  for (const metric of metrics) {
    const known = rows.filter((r) => !(r.date === today && UNFINISHED.has(metric)))
      .map((r) => r[metric]).filter((v) => Number.isFinite(v));
    counts[metric] = known.length;
    if (known.length < min) values[metric] = null;
    else if (CLOCK_METRICS.has(metric)) values[metric] = circularMean(known);
    else values[metric] = known.reduce((a, b) => a + b, 0) / known.length;
  }
  return { values, counts };
}

// `keys` in order, each with the rows that `keyOf` files under it.
function grouped(rows, keys, keyOf) {
  const groups = new Map(keys.map((key) => [key, []]));
  for (const row of rows) groups.get(keyOf(row.date))?.push(row);
  return [...groups];
}

function periodTrends(rows, { end, today }) {
  if (!end) return { weeks: [], months: [], monthChange: {} };
  const past = rows.filter((r) => r.date <= end);
  const monday = mondayOf(end);
  const starts = Array.from({ length: WEEKS }, (_, i) => addDays(monday, 7 * (i + 1 - WEEKS)));
  const weeks = grouped(past, starts, mondayOf)
    .map(([start, list]) => ({ start, ...summarise(list, TREND_METRICS, WEEK_MIN, today) }));
  const months = grouped(past, monthsEnding(end, MONTHS), (date) => date.slice(0, 7))
    .map(([month, list]) => ({ month, ...summarise(list, TREND_METRICS, MONTH_MIN, today) }));
  const [before, last] = months.slice(-2);
  const monthChange = Object.fromEntries(TREND_METRICS.map((metric) => {
    const current = last.values[metric];
    const previous = before.values[metric];
    const difference = current === null || previous === null ? null : current - previous;
    return [metric, { current, previous, difference }];
  }));
  return { weeks, months, monthChange };
}

// Monday to Sunday over the 12 weeks ending on `end`; weekday 0 is Sunday.
function weekdayStats(rows, { end, today }) {
  if (!end) return [];
  const from = addDays(end, 1 - WEEKDAY_DAYS);
  const recent = rows.filter((r) => r.date >= from && r.date <= end);
  return grouped(recent, MONDAY_FIRST, weekday)
    .map(([day, list]) => ({ weekday: day, ...summarise(list, WEEKDAY_METRICS, WEEKDAY_MIN, today) }));
}

module.exports = { periodTrends, weekdayStats, monthsEnding, MONTHS };
