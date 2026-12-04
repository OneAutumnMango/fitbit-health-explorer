// compare.js — one day's steps, sleep and resting heart rate against the mean of
// the 7 calendar days before it, with at most one headline.
const { addDays } = require('./baselines');

const WINDOW_DAYS = 7;
const MIN_DAYS = 3;
const SLEEP_SHORT_MIN = 60;
const HR_HIGH_BPM = 4;
const HR_MIN_DAYS = 4;

// Drops floating point noise, so that a difference of exactly 4 stays 4.
const exact = (v) => Math.round(v * 1e6) / 1e6;

// `1h` or `1h 15m`; only used from an hour up.
function duration(min) {
  const total = Math.round(min);
  const m = total % 60;
  return `${Math.floor(total / 60)}h${m ? ` ${m}m` : ''}`;
}

function against(day, window, key) {
  const current = Number.isFinite(day?.[key]) ? day[key] : null;
  const values = window.map((r) => r[key]).filter(Number.isFinite);
  const count = values.length;
  const average = count < MIN_DAYS ? null : exact(values.reduce((a, b) => a + b, 0) / count);
  const difference = current == null || average == null ? null : exact(current - average);
  return { current, average, difference, count };
}

function headlineFor(sleep, restingHr, needMin) {
  const short = sleep.current == null ? null : needMin - sleep.current;
  if (short >= SLEEP_SHORT_MIN) return `You slept ${duration(short)} below your sleep need.`;
  if (restingHr.count >= HR_MIN_DAYS && restingHr.difference >= HR_HIGH_BPM) {
    return `Resting heart rate is ${Math.round(restingHr.difference * 10) / 10} bpm above your 7-day average.`;
  }
  return null;
}

// `records` are daily metrics with a `date`, in any order and of any range.
function compare(records, date, needMin) {
  const from = addDays(date, -WINDOW_DAYS);
  const window = records.filter((r) => r.date >= from && r.date < date);
  const day = records.find((r) => r.date === date);
  const steps = against(day, window, 'steps');
  const sleep = against(day, window, 'sleepAsleepMin');
  const restingHr = against(day, window, 'restingHr');
  return { date, steps, sleep, restingHr, headline: headlineFor(sleep, restingHr, needMin) };
}

module.exports = { compare };
