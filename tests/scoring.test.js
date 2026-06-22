const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DataStore } = require('../data-store');
const { addDays } = require('../baselines');
const {
  recoveryScore, sleepScore, strainScore, readinessScore, bioAgeScore, computeAndSaveScores,
} = require('../scoring');

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-score-'));
  return new DataStore({ dir }).init();
}

const flatBaseline = {
  metrics: {
    hrv: { mean: 50, sd: 10, n: 30 },
    restingHr: { mean: 65, sd: 5, n: 30 },
    sleepAsleepMin: { mean: 420, sd: 40, n: 30 },
    respiratoryRate: { mean: 16, sd: 1, n: 30 },
  },
};

test('recovery ≈ 50% at baseline', () => {
  const record = { hrv: 50, restingHr: 65, sleepAsleepMin: 420, respiratoryRate: 16 };
  const r = recoveryScore({ record, baselines: flatBaseline });
  assert.ok(Math.abs(r.value - 50) <= 1, `expected ~50, got ${r.value}`);
});

test('recovery high when HRV up + RHR down', () => {
  const record = { hrv: 75, restingHr: 58, sleepAsleepMin: 470, respiratoryRate: 15 };
  const r = recoveryScore({ record, baselines: flatBaseline });
  assert.ok(r.value > 70, `expected >70, got ${r.value}`);
  assert.equal(r.category, 'high');
});

test('recovery low when HRV down + RHR up', () => {
  const record = { hrv: 30, restingHr: 75, sleepAsleepMin: 360, respiratoryRate: 18 };
  const r = recoveryScore({ record, baselines: flatBaseline });
  assert.ok(r.value < 30, `expected <30, got ${r.value}`);
  assert.equal(r.category, 'low');
});

test('recovery null without baseline', () => {
  const r = recoveryScore({ record: { hrv: 50 }, baselines: { metrics: {} } });
  assert.equal(r.value, null);
});

test('recovery normalizes weights over present components', () => {
  // only HRV available; should still produce a value
  const r = recoveryScore({ record: { hrv: 70 }, baselines: { metrics: { hrv: { mean: 50, sd: 10, n: 30 } } } });
  assert.ok(r.value > 90);
});

test('sleepScore rewards full restorative night', () => {
  const record = {
    sleepAsleepMin: 470, sleepDurationMin: 500, sleepEfficiency: 94,
    sleepStages: { DEEP: 90, REM: 130, LIGHT: 250, AWAKE: 30 },
  };
  const s = sleepScore({ record, settings: { sleepNeedBaseMinutes: 480 } });
  assert.ok(s.value >= 85, `expected high, got ${s.value}`);
});

test('sleepScore penalizes short fragmented night', () => {
  const record = {
    sleepAsleepMin: 240, sleepDurationMin: 360, sleepEfficiency: 67,
    sleepStages: { DEEP: 20, REM: 30, LIGHT: 190, AWAKE: 120 },
  };
  const s = sleepScore({ record, settings: { sleepNeedBaseMinutes: 480 } });
  assert.ok(s.value < 60, `expected low, got ${s.value}`);
});

test('strain increases with load and stays in 0–21', () => {
  const light = strainScore({ record: { azmTotal: 1, activeEnergyKcal: 80, steps: 2000 } });
  const hard = strainScore({ record: { azmTotal: 60, activeEnergyKcal: 900, steps: 18000 } });
  assert.ok(light.value < hard.value);
  assert.ok(hard.value <= 21 && light.value >= 0);
  assert.equal(strainScore({ record: {} }).value, 0);
});

test('readiness blends recovery, sleep, strain', () => {
  const r = readinessScore({ recovery: { value: 80 }, sleep: { value: 80 }, recentStrain: 5 });
  assert.ok(r.value > 75);
  assert.equal(readinessScore({}).value, null);
});

test('bio age trends younger with strong signals', () => {
  const b = bioAgeScore({
    profileAge: 32,
    recovery: { value: 84 },
    sleep: { value: 86 },
    readiness: { value: 82 },
    strain: { value: 14 },
  });
  assert.ok(b.value < 32, `expected younger than 32, got ${b.value}`);
  assert.ok(b.paceOfAging < 1, `expected pace <1, got ${b.paceOfAging}`);
});

test('bio age is null without profile age', () => {
  const b = bioAgeScore({
    profileAge: null,
    recovery: { value: 80 },
    sleep: { value: 80 },
    readiness: { value: 80 },
    strain: { value: 14 },
  });
  assert.equal(b.value, null);
});

test('computeAndSaveScores persists for a day with baseline history', () => {
  const s = freshStore();
  s.setSetting('profile', { age: 30 });
  // Varied history so baselines have non-zero SD (real data always varies).
  for (let i = 1; i <= 30; i++) {
    s.upsertDailyMetric(addDays('2026-06-22', -i), {
      hrv: 45 + (i % 7), restingHr: 64 + (i % 4), sleepAsleepMin: 400 + (i % 5) * 15,
      respiratoryRate: 15.5 + (i % 3) * 0.5,
      azmTotal: 8 + (i % 6), activeEnergyKcal: 280 + (i % 5) * 20, steps: 5000 + (i % 7) * 500,
      sleepDurationMin: 440 + (i % 4) * 10, sleepEfficiency: 90 + (i % 5),
      sleepStages: { DEEP: 70, REM: 100, LIGHT: 250, AWAKE: 30 },
    });
  }
  s.upsertDailyMetric('2026-06-22', {
    hrv: 70, restingHr: 60, sleepAsleepMin: 460, respiratoryRate: 15,
    azmTotal: 20, activeEnergyKcal: 400, steps: 9000,
    sleepDurationMin: 480, sleepEfficiency: 95, sleepStages: { DEEP: 90, REM: 120, LIGHT: 240, AWAKE: 20 },
  });
  const scores = computeAndSaveScores(s, '2026-06-22');
  assert.ok(scores.recovery.value > 60, `recovery ${scores.recovery.value}`);
  assert.ok(scores.sleep.value > 70, `sleep ${scores.sleep.value}`);
  assert.ok(scores.strain.value > 0);
  assert.ok(scores.readiness.value > 60, `readiness ${scores.readiness.value}`);
  assert.ok(scores.bioAge.value != null, 'bio age should be computed');
  // persisted
  const saved = s.getScores('2026-06-22');
  assert.equal(saved.recovery, scores.recovery.value);
  assert.equal(saved.bioAge, scores.bioAge.value);
  assert.ok(saved.detail);
});
