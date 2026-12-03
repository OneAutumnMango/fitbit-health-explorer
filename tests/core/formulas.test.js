// Expected numbers are worked by hand from spec §7a, not taken from the code.
const { test } = require('node:test');
const assert = require('node:assert');
const f = require('../../src/core/formulas');
const { stats } = require('../../src/core/baselines');

const close = (actual, expected, tol = 1e-4) => assert.ok(
  typeof actual === 'number' && Math.abs(actual - expected) <= tol, `expected ${expected}, got ${actual}`,
);
const ms = (ln) => Math.exp(ln);
const times = (n, v) => Array(n).fill(v);
// ln mean 4.0, sample SD sqrt(14 * 0.01 / 13) = 0.103775
const BASE = [...times(7, ms(3.9)), ...times(7, ms(4.1))];

test('hrvStatus compares the 7-day ln mean with mean ± 0.5 SD', () => {
  // range exp(4 ∓ 0.051887) = 51.8 to 57.5 ms
  assert.deepStrictEqual(f.hrvStatus({ recent: times(4, ms(4)), baseline: BASE }), {
    status: 'within', mean7Ms: 54.6, lowMs: 51.8, highMs: 57.5, readings: 4, baselineReadings: 14,
  });
  const below = f.hrvStatus({ recent: times(4, ms(3.9)), baseline: BASE });
  assert.equal(below.status, 'below');
  assert.equal(below.mean7Ms, 49.4);
  assert.equal(f.hrvStatus({ recent: times(7, ms(4.1)), baseline: BASE }).status, 'above');
});

test('hrvStatus averages logs, not milliseconds', () => {
  // geometric mean of 25 and 100 is 50 (arithmetic 62.5)
  assert.equal(f.hrvStatus({ recent: [25, 100, 25, 100], baseline: BASE }).mean7Ms, 50);
});

test('hrvStatus needs 4 recent and 14 baseline readings', () => {
  const few = f.hrvStatus({ recent: [50, 50, 50, null, 0], baseline: BASE });
  assert.equal(few.status, null);
  assert.ok(few.reason);
  assert.equal(few.readings, 3);
  assert.equal(few.mean7Ms, null);
  const short = f.hrvStatus({ recent: times(4, 50), baseline: [...BASE.slice(1), undefined] });
  assert.equal(short.status, null);
  assert.ok(short.reason);
  assert.equal(short.baselineReadings, 13);
  assert.equal(short.lowMs, null);
});

test('hrvStatus with a constant history is within', () => {
  assert.equal(f.hrvStatus({ recent: times(7, 47), baseline: times(60, 47) }).status, 'within');
});

test('sleepScore weighs duration, efficiency and regularity', () => {
  // 0.5*0.9 + 0.25*1 + 0.25*0.8 = 0.90
  assert.equal(f.sleepScore({ asleepMin: 432, inBedMin: 480, sri: 80 }).value, 90);
  // 0.5*0.75 + 0.25*(0.75/0.85) + 0.25*0.6 = 0.7456
  assert.equal(f.sleepScore({ asleepMin: 360, inBedMin: 480, sri: 60 }).value, 75);
  // need met and capped; negative SRI counts as 0: 0.75
  assert.equal(f.sleepScore({ asleepMin: 600, inBedMin: 620, sri: -20 }).value, 75);
  assert.equal(f.sleepScore({ asleepMin: 360, inBedMin: 360, needMin: 360, sri: 100 }).value, 100);
});

test('sleepScore renormalises over the parts present', () => {
  // (0.375 + 0.22059) / 0.75
  assert.equal(f.sleepScore({ asleepMin: 360, inBedMin: 480 }).value, 79);
  // (0.375 + 0.15) / 0.75
  assert.equal(f.sleepScore({ asleepMin: 360, sri: 60 }).value, 70);
  assert.equal(f.sleepScore({ asleepMin: 360, inBedMin: null, sri: null }).value, 75);
});

test('sleepScore gives no score without asleep minutes', () => {
  for (const asleepMin of [undefined, null, 0]) {
    const s = f.sleepScore({ asleepMin, inBedMin: 480, sri: 80 });
    assert.equal(s.value, null);
    assert.ok(s.reason);
  }
});

const A = [true, true, false, false];
const B = [true, false, false, false];

test('sleepRegularity runs from -100 to 100', () => {
  assert.equal(f.sleepRegularity(times(5, A)), 100);
  const inverse = A.map((x) => !x);
  assert.equal(f.sleepRegularity([A, inverse, A, inverse, A]), -100);
});

test('sleepRegularity skips pairs touching a missing day', () => {
  // compared pairs 0-1 (4 same), 3-4 (3), 4-5 (3): 200 * 10/12 - 100
  close(f.sleepRegularity([A, A, null, A, B, A]), 66.6667);
});

test('sleepRegularity needs 5 days with data and a consecutive pair', () => {
  assert.equal(f.sleepRegularity([A, A, A, A, null, null, null]), null);
  assert.equal(f.sleepRegularity([A, null, A, null, A, null, A, null, A]), null);
});

test('trimp sums weighted minutes at or above 30% of reserve', () => {
  // rest 60, max 180: x = 0.5, 0.3, 0.29 (ignored), capped 1; 50 bpm ignored
  const minutes = [120, 96, 95, 200, 50, null];
  const input = { minutes, restingHr: 60, maxHr: 180 };
  close(f.trimp({ ...input, sex: 'male' }), 5.542707);
  close(f.trimp({ ...input, sex: 'female' }), 5.985330);
  assert.equal(f.trimp({ ...input, minutes: [60, 70], sex: 'male' }), 0);
});

test('trimp is null when an input is missing', () => {
  const ok = { minutes: [120], restingHr: 60, maxHr: 180, sex: 'male' };
  for (const bad of [
    { sex: null }, { restingHr: null }, { maxHr: undefined }, { maxHr: 60 },
    { minutes: [] }, { minutes: [null] }, { minutes: undefined },
  ]) assert.equal(f.trimp({ ...ok, ...bad }), null, JSON.stringify(bad));
});

test('tanakaMaxHr and loadGauge', () => {
  assert.equal(f.tanakaMaxHr(40), 180);
  assert.equal(f.tanakaMaxHr(null), null);
  assert.equal(f.loadGauge(0), 0);
  assert.equal(f.loadGauge(50), 8.3);
  assert.equal(f.loadGauge(100), 13.3);
  assert.equal(f.loadGauge(100, 50), 18.2);
  assert.equal(f.loadGauge(null), null);
});

test('ewma skips days without data', () => {
  // lambda = 0.5
  assert.deepStrictEqual(f.ewma([10, null, 20, 30], 3), [10, null, 15, 22.5]);
  assert.deepStrictEqual(f.ewma([null, 8, 0], 3), [null, 8, 4]);
});

test('paIndex multiplies allowed answers only', () => {
  assert.equal(f.paIndex({ frequency: 3, duration: 1.5, intensity: 10 }), 45);
  assert.equal(f.paIndex({ frequency: 0, duration: 1, intensity: 5 }), 0);
  assert.equal(f.paIndex({ frequency: 2.5, duration: 1, intensity: 5 }), null);
  assert.equal(f.paIndex({ frequency: 2, duration: null, intensity: 5 }), null);
  assert.equal(f.paIndex({ frequency: 2, duration: 1, intensity: 1 }), null);
});

test('vo2Peak follows the Nes equations', () => {
  const input = { age: 40, pa: 10, waistCm: 90, restingHr: 60 };
  // 100.27 - 11.84 + 2.26 - 33.21 - 9.30
  close(f.vo2Peak({ ...input, sex: 'male' }), 48.18);
  // 74.736 - 9.88 + 1.98 - 20.72 (waist 80) - 6.84
  close(f.vo2Peak({ ...input, waistCm: 80, sex: 'female' }), 39.276);
  for (const bad of [{ sex: null }, { age: null }, { pa: null }, { waistCm: null }, { restingHr: undefined }]) {
    assert.equal(f.vo2Peak({ ...input, sex: 'male', ...bad }), null, JSON.stringify(bad));
  }
});

test('fitnessAge inverts the NTNU table', () => {
  const men = [[54, 25], [51.5, 30], [49, 35], [44.5, 50], [34, 75], [56, 21], [60, 20], [36.5, 70], [30, 75]];
  for (const [vo2, age] of men) close(f.fitnessAge(vo2, 'male'), age);
  const women = [[43, 25], [36, 50], [27, 75], [44.5, 20], [29, 70], [20, 75]];
  for (const [vo2, age] of women) close(f.fitnessAge(vo2, 'female'), age);
  assert.equal(f.fitnessAge(null, 'male'), null);
  assert.equal(f.fitnessAge(45, null), null);
});

test('fitnessAgeRange applies the standard error', () => {
  const men = f.fitnessAgeRange(47, 'male'); // 52.7 and 41.3
  close(men.low, 27.6);
  close(men.high, 57.3333);
  const women = f.fitnessAgeRange(34, 'female'); // 39.14 and 28.86
  close(women.low, 39.3);
  close(women.high, 70.35);
  assert.equal(f.fitnessAgeRange(null, 'male'), null);
});

// baselines.metrics.lnHrv holds statistics of ln(ms)
const baselines = {
  metrics: {
    lnHrv: { mean: Math.log(50), sd: 0.2, n: 30 },
    restingHr: { mean: 65, sd: 5, n: 30 },
    sleepAsleepMin: { mean: 420, sd: 40, n: 30 },
    respiratoryRate: { mean: 16, sd: 1, n: 30 },
  },
};
const hrvUp = 50 * Math.exp(0.2); // z = +1 on the log scale

test('recoveryScore uses ln(HRV)', () => {
  const r = f.recoveryScore({ record: { hrv: hrvUp }, baselines }); // Phi(1)
  assert.equal(r.value, 84);
  assert.equal(r.category, 'high');
  assert.deepStrictEqual(r.components, [{ key: 'hrv', z: 1, weight: 0.5 }]);
});

test('recoveryScore keeps the weights and signs', () => {
  // (0.5 - 0.25 + 0.15 - 0.1) / 1 = 0.3, Phi = 0.6179
  const record = { hrv: hrvUp, restingHr: 70, sleepAsleepMin: 460, respiratoryRate: 17 };
  assert.equal(f.recoveryScore({ record, baselines }).value, 62);
  // (0.5 - 0.25) / 0.75 = 0.3333, Phi = 0.6306
  assert.equal(f.recoveryScore({ record: { hrv: hrvUp, restingHr: 70 }, baselines }).value, 63);
  const custom = f.recoveryScore({ record, baselines, weights: { hrv: 1 } });
  assert.equal(custom.value, 84);
});

test('recoveryScore gives no score without usable inputs', () => {
  for (const record of [{}, { hrv: 0 }]) {
    const r = f.recoveryScore({ record, baselines });
    assert.equal(r.value, null);
    assert.ok(r.reason);
  }
  assert.equal(f.recoveryScore({ record: { hrv: 50 }, baselines: { metrics: {} } }).value, null);
});

test('recovery omits HRV when a constant history has only rounding spread', () => {
  const values = Array(30).fill(Math.log(16));
  const lnHrv = stats(values);
  const r = f.recoveryScore({ record: { hrv: 17 }, baselines: { metrics: { lnHrv } } });
  assert.equal(r.value, null);
  const noisy = f.recoveryScore({ record: { hrv: 17 }, baselines: { metrics: { lnHrv: { mean: Math.log(16), sd: 1e-15, n: 30 } } } });
  assert.equal(noisy.value, null);
});
