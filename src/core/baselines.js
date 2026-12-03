// baselines.js — rolling statistical baselines (mean / SD) per metric, used to
// normalize a given day's value against the user's recent personal range.
//
// Scores compare today's value to a trailing window (default 30 days, excluding
// the day itself) so "good"/"bad" is relative to the individual, Whoop-style.

const { localDate } = require('./dates');

// ---- date helpers (YYYY-MM-DD, no timezone math needed) ----
function parseISO(d) {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day));
}
function toISO(dt) {
  return dt.toISOString().slice(0, 10);
}
function addDays(iso, n) {
  const dt = parseISO(iso);
  dt.setUTCDate(dt.getUTCDate() + n);
  return toISO(dt);
}
function todayISO(timeZone = 'UTC') {
  return localDate(new Date(), timeZone);
}

// ---- statistics ----
function stats(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x));
  const n = v.length;
  if (n === 0) return { mean: null, sd: null, n: 0, min: null, max: null };
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1 ? v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0;
  return { mean, sd: Math.sqrt(variance), n, min: Math.min(...v), max: Math.max(...v) };
}

function zScore(value, base) {
  if (value == null || !base || base.sd == null || base.sd === 0 || base.n < 2) return null;
  return (value - base.mean) / base.sd;
}

// Metrics we maintain baselines for.
const BASELINE_METRICS = [
  'restingHr', 'hrv', 'spo2', 'respiratoryRate',
  'steps', 'activeEnergyKcal', 'hrAvg', 'azmTotal',
  'sleepDurationMin', 'sleepAsleepMin', 'sleepEfficiency',
];

function baselineFor(records, metric) {
  return stats(records.map((r) => r[metric]));
}

// Compute trailing-window baselines from the store.
// Window is [asOfDate - windowDays, asOfDate) — excludes asOfDate itself.
function computeBaselines(store, { asOfDate, windowDays } = {}) {
  const settings = store.getSettings();
  windowDays = windowDays || settings.baselineWindowDays || 30;
  asOfDate = asOfDate || todayISO();
  const start = addDays(asOfDate, -windowDays);
  const end = addDays(asOfDate, -1); // inclusive day before asOfDate
  const records = store.getMetricsRange(start, end);

  const metrics = {};
  for (const m of BASELINE_METRICS) metrics[m] = baselineFor(records, m);
  // HRV is compared on a log scale.
  metrics.lnHrv = stats(records.map((r) => (r.hrv > 0 ? Math.log(r.hrv) : null)));
  return { asOfDate, windowDays, start, end, n: records.length, metrics };
}

module.exports = {
  computeBaselines, stats, zScore, baselineFor,
  BASELINE_METRICS, addDays, todayISO, parseISO, toISO,
};
