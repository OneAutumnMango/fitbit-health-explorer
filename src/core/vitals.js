// vitals.js — the vitals watch: the last two days of resting heart rate against
// the user's own baseline, with breathing rate and HRV beside it for context.
const { addDays, stats, zScore } = require('./baselines');

const BASELINE_DAYS = 90;
const BASELINE_MIN = 7;
const ALERT_BPM = 4;
const WARNING_BPM = 3;
const CONTEXT_DAYS = 30;
const CONTEXT_MIN = 14;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// The day's value as standard deviations from the mean of the days before it.
// It never changes the level.
function contextFor(records, date, key) {
  const from = addDays(date, -CONTEXT_DAYS);
  const base = stats(records.filter((r) => r.date >= from && r.date < date).map((r) => r[key]));
  const found = records.find((r) => r.date === date)?.[key];
  const value = Number.isFinite(found) ? found : null;
  // A constant series of decimals can have an SD just above 0.
  const z = base.n < CONTEXT_MIN || base.min === base.max ? null : zScore(value, base);
  return { value, z: z == null ? null : Math.round(z * 10) / 10, count: base.n };
}

// `records` are daily metrics with a `date`, in any order; none after `end` is
// read. Null unless there is a resting heart rate on `end` or the day before.
function vitalsWatch(records, end) {
  const past = records.filter((r) => r.date <= end);
  const resting = new Map(past.filter((r) => Number.isFinite(r.restingHr)).map((r) => [r.date, r.restingHr]));
  const date = [end, addDays(end, -1)].find((d) => resting.has(d));
  if (!date) return null;

  const previous = addDays(date, -1);
  const nights = [previous, date].map((d) => ({ date: d, restingHr: resting.get(d) ?? null }));
  const from = addDays(previous, -BASELINE_DAYS);
  const baseline = [...resting].filter(([d]) => d >= from && d < previous).map(([, v]) => v);
  const baselineBpm = baseline.length < BASELINE_MIN ? null : median(baseline);

  let level = null;
  if (baselineBpm != null && resting.has(previous)) {
    // The lower of the two nights; rounding drops floating point noise.
    const above = Math.round((Math.min(...nights.map((n) => n.restingHr)) - baselineBpm) * 1e6) / 1e6;
    level = above >= ALERT_BPM ? 'alert' : above >= WARNING_BPM ? 'warning' : 'normal';
  }

  return {
    date,
    level,
    baselineBpm,
    baselineNights: baseline.length,
    nights,
    context: {
      respiratoryRate: contextFor(past, date, 'respiratoryRate'),
      hrv: contextFor(past, date, 'hrv'),
    },
  };
}

module.exports = { vitalsWatch };
