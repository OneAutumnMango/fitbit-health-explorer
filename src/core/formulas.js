// formulas.js — pure score maths (design spec §7a). No store access.
// A missing input gives null, never a default value. Constants marked
// "app estimate" are the app's own choice, not taken from a cited source.
const { stats, zScore } = require('./baselines');

const isNum = Number.isFinite;
const isPositive = (v) => isNum(v) && v > 0;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round1 = (v) => Math.round(v * 10) / 10;
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const isSex = (sex) => sex === 'male' || sex === 'female';

// ---- HRV status ----
const HRV_MIN_RECENT = 4; // app estimate
const HRV_MIN_BASELINE = 14; // app estimate
const HRV_BAND_SD = 0.5; // app estimate (a convention; definitions differ)

function hrvStatus({ recent = [], baseline = [] }) {
  const week = recent.filter(isPositive).map(Math.log);
  const base = baseline.filter(isPositive).map(Math.log);
  const weekMean = week.length >= HRV_MIN_RECENT ? mean(week) : null;
  let low = null;
  let high = null;
  if (base.length >= HRV_MIN_BASELINE) {
    const s = stats(base);
    low = s.mean - HRV_BAND_SD * s.sd;
    high = s.mean + HRV_BAND_SD * s.sd;
  }
  const toMs = (ln) => (ln == null ? null : round1(Math.exp(ln)));
  const result = {
    status: null,
    mean7Ms: toMs(weekMean),
    lowMs: toMs(low),
    highMs: toMs(high),
    readings: week.length,
    baselineReadings: base.length,
  };
  if (weekMean == null) result.reason = 'not enough HRV readings in the last 7 days';
  else if (low == null) result.reason = 'not enough HRV history for a baseline';
  // The tolerance keeps rounding error from flipping a constant history.
  else if (weekMean < low - 1e-9) result.status = 'below';
  else if (weekMean > high + 1e-9) result.status = 'above';
  else result.status = 'within';
  return result;
}

// ---- Sleep ----
const SLEEP_WEIGHTS = { duration: 0.5, efficiency: 0.25, regularity: 0.25 }; // app estimate
const SLEEP_FULL_EFFICIENCY = 0.85;

function sleepScore({ asleepMin, inBedMin, needMin = 480, sri }) {
  if (!isPositive(asleepMin)) return { value: null, reason: 'no sleep data' };
  if (!isPositive(needMin)) return { value: null, reason: 'no sleep need' };
  const components = {
    duration: Math.min(asleepMin / needMin, 1),
    efficiency: isPositive(inBedMin) ? Math.min(asleepMin / inBedMin / SLEEP_FULL_EFFICIENCY, 1) : null,
    regularity: isNum(sri) ? clamp(sri / 100, 0, 1) : null,
  };
  let sum = 0;
  let weight = 0;
  for (const [key, part] of Object.entries(components)) {
    if (part == null) continue;
    sum += SLEEP_WEIGHTS[key] * part;
    weight += SLEEP_WEIGHTS[key];
  }
  return { value: Math.round((100 * sum) / weight), components };
}

const SRI_MIN_DAYS = 5; // app estimate

function sleepRegularity(days) {
  if (days.filter(Boolean).length < SRI_MIN_DAYS) return null;
  let same = 0;
  let compared = 0;
  for (let d = 1; d < days.length; d++) {
    const previous = days[d - 1];
    const current = days[d];
    if (!previous || !current) continue;
    for (let i = 0; i < current.length; i++) {
      if (previous[i] === current[i]) same++;
      compared++;
    }
  }
  return compared ? (200 * same) / compared - 100 : null;
}

// ---- Load ----
const TRIMP_SEX = { male: { a: 0.64, b: 1.92 }, female: { a: 0.86, b: 1.67 } };
const TRIMP_MIN_RESERVE = 0.3; // app estimate

function trimp({ minutes, restingHr, maxHr, sex }) {
  if (!isSex(sex) || !isPositive(restingHr) || !isPositive(maxHr) || maxHr <= restingHr) return null;
  const valid = (minutes || []).filter(isPositive);
  if (!valid.length) return null;
  const { a, b } = TRIMP_SEX[sex];
  return valid.reduce((total, hr) => {
    const x = Math.min((hr - restingHr) / (maxHr - restingHr), 1);
    return x >= TRIMP_MIN_RESERVE ? total + a * Math.exp(b * x) * x : total;
  }, 0);
}

function tanakaMaxHr(age) {
  return isPositive(age) ? 208 - 0.7 * age : null;
}

const LOAD_TAU = 100; // app estimate

function loadGauge(value, tau = LOAD_TAU) {
  return isNum(value) ? round1(21 * (1 - Math.exp(-value / tau))) : null;
}

// One output per input. A null day stays null and does not move the average.
function ewma(values, n) {
  const lambda = 2 / (n + 1);
  let average = null;
  return values.map((v) => {
    if (!isNum(v)) return null;
    average = average == null ? v : lambda * v + (1 - lambda) * average;
    return average;
  });
}

// ---- Fitness age ----
const PA_ANSWERS = { frequency: [0, 1, 2, 3], duration: [1, 1.5], intensity: [0, 5, 10] };

function paIndex(answers) {
  let product = 1;
  for (const [key, allowed] of Object.entries(PA_ANSWERS)) {
    if (!allowed.includes(answers[key])) return null;
    product *= answers[key];
  }
  return product;
}

// Nes et al. 2011 non-exercise equations.
const NES = {
  male: { base: 100.27, age: 0.296, pa: 0.226, waist: 0.369, rhr: 0.155 },
  female: { base: 74.736, age: 0.247, pa: 0.198, waist: 0.259, rhr: 0.114 },
};

function vo2Peak({ sex, age, pa, waistCm, restingHr }) {
  if (!isSex(sex) || !isPositive(age) || !isNum(pa) || !isPositive(waistCm) || !isPositive(restingHr)) return null;
  const k = NES[sex];
  return k.base - k.age * age + k.pa * pa - k.waist * waistCm - k.rhr * restingHr;
}

// NTNU HUNT3 average VO2max per decade; 75 stands for "70+". Placing each
// average at the decade midpoint and interpolating is an app estimate.
const TABLE_AGES = [25, 35, 45, 55, 65, 75];
const TABLE_VO2 = {
  male: [54, 49, 47, 42, 39, 34],
  female: [43, 40, 38, 34, 31, 27],
};
const FITNESS_AGE_MIN = 20; // app estimate
const FITNESS_AGE_MAX = 75; // app estimate
const VO2_SEE = { male: 5.70, female: 5.14 };

function fitnessAge(vo2, sex) {
  if (!isNum(vo2) || !isSex(sex)) return null;
  const table = TABLE_VO2[sex];
  // The segment containing vo2; the end segments also extend past the table.
  let i = 0;
  while (i < table.length - 2 && vo2 < table[i + 1]) i++;
  const fraction = (table[i] - vo2) / (table[i] - table[i + 1]);
  const age = TABLE_AGES[i] + fraction * (TABLE_AGES[i + 1] - TABLE_AGES[i]);
  return clamp(age, FITNESS_AGE_MIN, FITNESS_AGE_MAX);
}

// The estimate plus and minus its standard error.
function vo2Range(vo2, sex) {
  if (!isNum(vo2) || !isSex(sex)) return null;
  return { low: vo2 - VO2_SEE[sex], high: vo2 + VO2_SEE[sex] };
}

// Higher VO2 means a younger fitness age, so +SEE gives the low end.
function fitnessAgeRange(vo2, sex) {
  if (!isNum(vo2) || !isSex(sex)) return null;
  return { low: fitnessAge(vo2 + VO2_SEE[sex], sex), high: fitnessAge(vo2 - VO2_SEE[sex], sex) };
}

// ---- Recovery (app estimate) ----
// Weighted baseline z-scores mapped through the normal CDF, so a day at the
// personal baseline is about 50. `baselines.metrics.lnHrv` must hold the
// statistics of ln(HRV ms); `record.hrv` is in ms.
const DEFAULT_RECOVERY_WEIGHTS = { hrv: 0.5, restingHr: 0.25, sleep: 0.15, respiratoryRate: 0.1 };

const LN_HRV_MIN_SD = 1e-9; // below this there is no spread

// Error function (Abramowitz & Stegun 7.1.26) → standard normal CDF.
function erf(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
const normalCDF = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
const recoveryCategory = (v) => (v <= 33 ? 'low' : v <= 66 ? 'moderate' : 'high');

function recoveryScore({ record, baselines, weights = DEFAULT_RECOVERY_WEIGHTS }) {
  const b = baselines.metrics || {};
  const comps = [];
  const add = (key, value, base, sign, w) => {
    const z = zScore(value, base);
    if (z != null && w > 0) comps.push({ key, z: sign * z, w });
  };
  // Rounding gives a constant history a tiny SD, which would blow up the z-score.
  const lnHrv = b.lnHrv?.sd < LN_HRV_MIN_SD ? null : b.lnHrv;
  add('hrv', isPositive(record.hrv) ? Math.log(record.hrv) : null, lnHrv, 1, weights.hrv);
  add('restingHr', record.restingHr, b.restingHr, -1, weights.restingHr);
  add('sleep', record.sleepAsleepMin, b.sleepAsleepMin, 1, weights.sleep);
  add('respiratoryRate', record.respiratoryRate, b.respiratoryRate, -1, weights.respiratoryRate);

  if (!comps.length) return { value: null, reason: 'insufficient baseline', components: [] };
  const wsum = comps.reduce((a, c) => a + c.w, 0);
  const composite = comps.reduce((a, c) => a + c.w * c.z, 0) / wsum;
  const value = clamp(Math.round(100 * normalCDF(composite)), 1, 99);
  return {
    value,
    category: recoveryCategory(value),
    composite: round1(composite),
    components: comps.map((c) => ({ key: c.key, z: round1(c.z), weight: c.w })),
  };
}

module.exports = {
  hrvStatus, sleepScore, sleepRegularity, trimp, tanakaMaxHr, loadGauge, ewma,
  paIndex, vo2Peak, fitnessAge, fitnessAgeRange, vo2Range, recoveryScore, DEFAULT_RECOVERY_WEIGHTS,
};
