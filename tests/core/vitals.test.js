const { test } = require('node:test');
const assert = require('node:assert');
const { vitalsWatch } = require('../../src/core/vitals');
const { addDays } = require('../../src/core/baselines');

const END = '2026-03-03'; // the windows cross month ends

// A record `n` days before END.
const ago = (n, fields) => ({ date: addDays(END, -n), ...fields });
// `count` records, the newest `from` days before END.
const run = (from, count, fields) => Array.from({ length: count }, (_, i) => ago(from + i, fields));
// A baseline of 60 bpm, then D-1 and D.
const watch = (previous, last, baseline = 7) => vitalsWatch([
  ...run(2, baseline, { restingHr: 60 }), ago(1, { restingHr: previous }), ago(0, { restingHr: last }),
], END);

test('both nights 4 bpm or more above the baseline are an alert', () => {
  assert.deepEqual(watch(64, 64), {
    date: END,
    level: 'alert',
    baselineBpm: 60,
    baselineNights: 7,
    nights: [{ date: '2026-03-02', restingHr: 64 }, { date: END, restingHr: 64 }],
    context: {
      respiratoryRate: { value: null, z: null, count: 0 },
      hrv: { value: null, z: null, count: 0 },
    },
  });
});

test('both nights 3 bpm or more above are a warning, one alone is normal', () => {
  assert.equal(watch(63, 66).level, 'warning');
  assert.equal(watch(66, 62).level, 'normal');
  assert.equal(watch(62, 66).level, 'normal');
  assert.equal(watch(63.9, 63.9).level, 'warning');
});

test('6 baseline nights give no level and no baseline', () => {
  const result = watch(70, 70, 6);
  assert.equal(result.level, null);
  assert.equal(result.baselineBpm, null);
  assert.equal(result.baselineNights, 6);
});

test('the baseline is the median of the 90 days before the two nights', () => {
  const result = vitalsWatch([
    ...run(92, 20, { restingHr: 90 }), // older than D-91
    ago(91, { restingHr: 50 }),
    ...run(2, 3, { restingHr: 58 }), ...run(5, 3, { restingHr: 61 }),
    ago(1, { restingHr: 80 }), ago(0, { restingHr: 80 }),
  ], END);
  assert.equal(result.baselineNights, 7);
  assert.equal(result.baselineBpm, 58);
});

test('a missing D-1 gives no level', () => {
  const result = vitalsWatch([...run(2, 7, { restingHr: 60 }), ago(1, { steps: 1 }), ago(0, { restingHr: 70 })], END);
  assert.equal(result.level, null);
  assert.equal(result.baselineBpm, 60);
  assert.deepEqual(result.nights[0], { date: '2026-03-02', restingHr: null });
});

test('D may be the day before the end, but no older', () => {
  const upTo = (n) => vitalsWatch(run(n, 10, { restingHr: 60 }), END);
  assert.equal(upTo(1).date, '2026-03-02');
  assert.equal(upTo(1).level, 'normal');
  assert.equal(upTo(3), null);
  assert.equal(upTo(2), null);
  assert.equal(vitalsWatch([], END), null);
});

test('records after the end are not read, in any order', () => {
  const records = [
    ago(-1, { restingHr: 90, hrv: 500 }), ago(0, { restingHr: 60 }),
    ...run(1, 8, { restingHr: 60 }), ago(-2, { restingHr: 90 }),
  ];
  const result = vitalsWatch(records, END);
  assert.equal(result.date, END);
  assert.equal(result.level, 'normal');
  assert.equal(result.context.hrv.count, 0);
});

// 14 days of context alternating 39 and 41: mean 40, sample SD sqrt(14/13).
const context = (value, days = 14) => vitalsWatch([
  ...Array.from({ length: days }, (_, i) => ago(i + 1, { restingHr: 60, hrv: i % 2 ? 41 : 39, respiratoryRate: 15 })),
  ago(31, { hrv: 900 }),
  ago(0, { restingHr: 60, hrv: value, respiratoryRate: 18 }),
], END);

test('context is the z against the 30 days before D, and never changes the level', () => {
  const result = context(80);
  assert.deepEqual(result.context.hrv, { value: 80, z: 38.5, count: 14 });
  assert.equal(result.level, 'normal');
  assert.deepEqual(result.context.respiratoryRate, { value: 18, z: null, count: 14 }); // SD 0
});

test('13 context days, or no value on D, give no z', () => {
  assert.deepEqual(context(80, 13).context.hrv, { value: 80, z: null, count: 13 });
  assert.deepEqual(context(undefined).context.hrv, { value: null, z: null, count: 14 });
});

test('a constant decimal series has no z, though its SD is not exactly 0', () => {
  const records = [
    ...run(1, 14, { restingHr: 60, respiratoryRate: 15.3 }),
    ago(0, { restingHr: 60, respiratoryRate: 16.3 }),
  ];
  assert.deepEqual(vitalsWatch(records, END).context.respiratoryRate, { value: 16.3, z: null, count: 14 });
});

test('64.1 on a 60.1 baseline is an alert despite floating point', () => {
  const records = [...run(2, 7, { restingHr: 60.1 }), ...run(0, 2, { restingHr: 64.1 })];
  assert.equal(vitalsWatch(records, END).level, 'alert');
});

test('an even number of baseline nights can give a fractional median', () => {
  const records = [...run(2, 4, { restingHr: 60 }), ...run(6, 4, { restingHr: 61 }), ...run(0, 2, { restingHr: 64 })];
  const result = vitalsWatch(records, END);
  assert.equal(result.baselineBpm, 60.5);
  assert.equal(result.level, 'warning');
});

test('D-30 is inside the context window, D-31 is not', () => {
  const records = [ago(0, { restingHr: 60 }), ago(30, { hrv: 40 }), ago(31, { hrv: 40 })];
  assert.equal(vitalsWatch(records, END).context.hrv.count, 1);
});

test('an alert on the day before the end is still given', () => {
  const records = [...run(3, 7, { restingHr: 60 }), ...run(1, 2, { restingHr: 64 })];
  const result = vitalsWatch(records, END);
  assert.equal(result.date, '2026-03-02');
  assert.equal(result.level, 'alert');
});
