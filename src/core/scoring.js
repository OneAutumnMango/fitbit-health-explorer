// scoring.js — derived health scores (Recovery, Sleep, Strain, Readiness).
//
// All scoring functions are PURE: they take a day's metric record + trailing
// baselines + settings and return a score object with transparent components.
// This keeps the model unit-testable and tunable (weights live in settings).
const { computeBaselines, zScore } = require('./baselines');

// ---- math helpers ----
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function round1(v) { return Math.round(v * 10) / 10; }
function neg(x) { return x == null ? null : -x; }

// Error function (Abramowitz & Stegun 7.1.26) → standard normal CDF.
function erf(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
function normalCDF(z) { return 0.5 * (1 + erf(z / Math.SQRT2)); }

function recoveryCategory(v) { return v <= 33 ? 'low' : v <= 66 ? 'moderate' : 'high'; }
function strainCategory(v) { return v < 10 ? 'light' : v < 14 ? 'moderate' : v < 18 ? 'high' : 'all-out'; }

const DEFAULT_RECOVERY_WEIGHTS = { hrv: 0.5, restingHr: 0.25, sleep: 0.15, respiratoryRate: 0.1 };
const DEFAULT_BIO_AGE_WEIGHTS = { recovery: 0.35, sleep: 0.25, readiness: 0.2, strainBalance: 0.2 };

// ---- Recovery (0–100%) ----
// Composite of baseline-relative z-scores mapped through the normal CDF, so a
// day at the personal baseline ≈ 50%. Higher HRV / sleep good; higher RHR /
// respiratory rate bad. Weights normalize over the components actually present.
function recoveryScore({ record, baselines, weights = DEFAULT_RECOVERY_WEIGHTS }) {
  const b = baselines.metrics || {};
  const comps = [];
  const add = (key, z, w) => { if (z != null && w > 0) comps.push({ key, z, w }); };
  add('hrv', zScore(record.hrv, b.hrv), weights.hrv);
  add('restingHr', neg(zScore(record.restingHr, b.restingHr)), weights.restingHr);
  add('sleep', zScore(record.sleepAsleepMin, b.sleepAsleepMin), weights.sleep);
  add('respiratoryRate', neg(zScore(record.respiratoryRate, b.respiratoryRate)), weights.respiratoryRate);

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

// ---- Sleep score (0–100%) ----
function sleepScore({ record, settings }) {
  if (record.sleepAsleepMin == null && record.sleepDurationMin == null) {
    return { value: null, reason: 'no sleep data' };
  }
  const need = (settings && settings.sleepNeedBaseMinutes) || 480;
  const asleep = record.sleepAsleepMin != null ? record.sleepAsleepMin : record.sleepDurationMin;
  const inbed = record.sleepDurationMin != null ? record.sleepDurationMin : asleep;
  const stages = record.sleepStages || {};

  const durationPct = clamp(asleep / need, 0, 1);
  const efficiency = inbed > 0
    ? clamp(record.sleepEfficiency != null ? record.sleepEfficiency / 100 : asleep / inbed, 0, 1)
    : 0;
  const restorative = asleep > 0
    ? clamp(((stages.DEEP || 0) + (stages.REM || 0)) / asleep / 0.45, 0, 1)
    : 0;
  const awake = stages.AWAKE || 0;
  const disturbance = (asleep + awake) > 0
    ? clamp(1 - (awake / (asleep + awake)) / 0.15, 0, 1)
    : 1;

  const w = { duration: 0.5, efficiency: 0.2, restorative: 0.2, disturbance: 0.1 };
  const value = clamp(Math.round(100 * (
    w.duration * durationPct + w.efficiency * efficiency +
    w.restorative * restorative + w.disturbance * disturbance
  )), 1, 100);

  return {
    value,
    category: recoveryCategory(value),
    components: {
      durationPct: round1(durationPct), efficiency: round1(efficiency),
      restorative: round1(restorative), disturbance: round1(disturbance),
      needMin: need, asleepMin: asleep, inBedMin: inbed,
    },
  };
}

// ---- Strain (0–21) ----
// Logarithmic cardiovascular/exertion load approximated from weighted active
// zone minutes, active energy, and steps. Constants are tunable.
function strainScore({ record, settings }) {
  const azm = record.azmTotal || 0;
  const energy = record.activeEnergyKcal || 0;
  const steps = record.steps || 0;
  const raw = azm * 1.0 + energy / 100 + steps / 2000;

  const K = (settings && settings.strainK) || 6.0;
  const S = (settings && settings.strainS) || 6.0;
  if (raw <= 0) return { value: 0, raw: 0, category: 'light' };
  const value = clamp(K * Math.log1p(raw / S), 0, 21);
  return { value: round1(value), raw: round1(raw), category: strainCategory(value) };
}

// ---- Readiness (0–100) ----  (Bevel-style blend)
function readinessScore({ recovery, sleep, recentStrain }) {
  const parts = [];
  if (recovery && recovery.value != null) parts.push({ v: recovery.value, w: 0.5 });
  if (sleep && sleep.value != null) parts.push({ v: sleep.value, w: 0.35 });
  if (recentStrain != null) parts.push({ v: clamp(100 - (recentStrain / 21) * 100, 0, 100), w: 0.15 });
  if (!parts.length) return { value: null, reason: 'insufficient inputs' };
  const wsum = parts.reduce((a, p) => a + p.w, 0);
  const value = clamp(Math.round(parts.reduce((a, p) => a + p.v * p.w, 0) / wsum), 1, 100);
  return { value, category: recoveryCategory(value) };
}

// ---- Physiological Age (years) ----
// WHOOP-inspired age estimate using Fitbit-derived readiness signals.
// Positive ageDelta means "years younger than chronological age".
function bioAgeScore({
  profileAge, recovery, sleep, readiness, strain,
  prevBioAge, weights = DEFAULT_BIO_AGE_WEIGHTS,
}) {
  if (!(typeof profileAge === 'number' && Number.isFinite(profileAge) && profileAge > 0)) {
    return { value: null, reason: 'no profile age' };
  }

  const strainBalance = strain && strain.value != null
    ? clamp(100 * (1 - Math.min(Math.abs(strain.value - 14) / 14, 1)), 0, 100)
    : null;
  const comps = [];
  const add = (key, v, w) => { if (v != null && w > 0) comps.push({ key, v, w }); };
  add('recovery', recovery && recovery.value, weights.recovery);
  add('sleep', sleep && sleep.value, weights.sleep);
  add('readiness', readiness && readiness.value, weights.readiness);
  add('strainBalance', strainBalance, weights.strainBalance);
  if (!comps.length) return { value: null, reason: 'insufficient inputs' };

  const wsum = comps.reduce((a, c) => a + c.w, 0);
  const composite = comps.reduce((a, c) => a + c.v * c.w, 0) / wsum; // 0-100
  const instantDelta = clamp((50 - composite) / 3, -12, 12);
  const instantAge = profileAge + instantDelta;
  const smoothedAge = prevBioAge != null ? (prevBioAge * 0.8 + instantAge * 0.2) : instantAge;
  const paceOfAging = clamp(1 + (50 - composite) / 50, 0.6, 1.4); // <1 slower, >1 faster
  const value = round1(smoothedAge);
  const ageDelta = round1(profileAge - value);

  return {
    value,
    profileAge: round1(profileAge),
    ageDelta,
    paceOfAging: round1(paceOfAging),
    composite: round1(composite),
    components: comps.map((c) => ({ key: c.key, value: round1(c.v), weight: c.w })),
  };
}

// ---- orchestration ----
// Pure: compute all scores for one day from prepared inputs.
function scoreDay({ record, baselines, settings, recentStrain }) {
  const weights = (settings && settings.scoreWeights && settings.scoreWeights.recovery) || DEFAULT_RECOVERY_WEIGHTS;
  const recovery = recoveryScore({ record, baselines, weights });
  const sleep = sleepScore({ record, settings });
  const strain = strainScore({ record, settings });
  const readiness = readinessScore({ recovery, sleep, recentStrain });
  const profileAgeRaw = settings && settings.profile ? settings.profile.age : null;
  const profileAgeNum = Number(profileAgeRaw);
  const profileAge = Number.isFinite(profileAgeNum) && profileAgeNum > 0 ? profileAgeNum : null;
  const prevBioAge = settings && typeof settings.prevBioAge === 'number' ? settings.prevBioAge : null;
  const bioAge = bioAgeScore({ profileAge, recovery, sleep, readiness, strain, prevBioAge });
  return { date: record.date, recovery, sleep, strain, readiness, bioAge };
}

// Gather inputs from the store, compute, persist, and return scores for `date`.
function computeAndSaveScores(store, date) {
  const record = store.getDailyMetric(date);
  if (!record) return null;
  const settings = store.getSettings();
  const baselines = computeBaselines(store, { asOfDate: date });

  // Recent strain = the prior day's strain (independent of today's scores).
  const { addDays } = require('./baselines');
  const prevDate = addDays(date, -1);
  const prev = store.getDailyMetric(prevDate);
  const prevScores = store.getScores(prevDate);
  const recentStrain = prev ? strainScore({ record: prev, settings }).value : null;

  const withPrev = Object.assign({}, settings, {
    prevBioAge: prevScores && typeof prevScores.bioAge === 'number' ? prevScores.bioAge : null,
  });
  const scores = scoreDay({ record, baselines, settings: withPrev, recentStrain });
  store.saveScores(date, {
    recovery: scores.recovery.value,
    sleep: scores.sleep.value,
    strain: scores.strain.value,
    readiness: scores.readiness.value,
    bioAge: scores.bioAge.value,
    paceOfAging: scores.bioAge.paceOfAging,
    detail: scores,
    baselineN: baselines.n,
  });
  return scores;
}

// Compute+save scores for the dates in [from, to] that have metrics, oldest
// first. One transaction: a commit per day would block the server far longer.
function recomputeRange(store, from, to) {
  const dates = store.getMetricsRange(from, to).map((m) => m.date);
  let n = 0;
  store._transaction(() => {
    for (const d of dates) { if (computeAndSaveScores(store, d)) n++; }
  });
  return n;
}

// Compute+save scores for every date that has metrics (used after a sync).
function recomputeAll(store) {
  return recomputeRange(store);
}

module.exports = {
  recoveryScore, sleepScore, strainScore, readinessScore, bioAgeScore,
  scoreDay, computeAndSaveScores, recomputeRange, recomputeAll,
  normalCDF, clamp, DEFAULT_RECOVERY_WEIGHTS, DEFAULT_BIO_AGE_WEIGHTS,
};
