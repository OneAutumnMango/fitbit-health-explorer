const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DataStore } = require('../data-store');
const { computeBaselines, stats, zScore, addDays } = require('../baselines');

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-base-'));
  return new DataStore({ dir }).init();
}

test('stats computes mean, sample SD, n', () => {
  const s = stats([2, 4, 4, 4, 5, 5, 7, 9]);
  assert.equal(s.n, 8);
  assert.equal(s.mean, 5);
  // sample SD of this set is ~2.138
  assert.ok(Math.abs(s.sd - 2.138) < 0.01);
});

test('stats ignores non-numbers and handles empty', () => {
  assert.equal(stats([]).n, 0);
  assert.equal(stats([null, undefined, NaN, 3]).n, 1);
});

test('zScore returns null without enough baseline', () => {
  assert.equal(zScore(50, { mean: 50, sd: 0, n: 5 }), null);
  assert.equal(zScore(50, { mean: 50, sd: 5, n: 1 }), null);
  assert.equal(zScore(60, { mean: 50, sd: 5, n: 10 }), 2);
});

test('addDays handles month boundaries', () => {
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2026-06-22', -7), '2026-06-15');
});

test('computeBaselines excludes the asOf day and uses trailing window', () => {
  const s = freshStore();
  // 10 days of HRV ending 2026-06-21; asOf 2026-06-22 should use these.
  for (let i = 0; i < 10; i++) {
    s.upsertDailyMetric(addDays('2026-06-21', -i), { hrv: 40 + i, restingHr: 60 });
  }
  // asOf day value should NOT be included
  s.upsertDailyMetric('2026-06-22', { hrv: 999, restingHr: 999 });

  const b = computeBaselines(s, { asOfDate: '2026-06-22', windowDays: 30 });
  assert.equal(b.metrics.hrv.n, 10);
  assert.ok(b.metrics.hrv.max <= 49); // 999 excluded
  assert.equal(b.metrics.restingHr.mean, 60);
});

test('computeBaselines respects window length', () => {
  const s = freshStore();
  for (let i = 0; i < 40; i++) {
    s.upsertDailyMetric(addDays('2026-06-21', -i), { hrv: 50 });
  }
  const b = computeBaselines(s, { asOfDate: '2026-06-22', windowDays: 7 });
  assert.equal(b.metrics.hrv.n, 7);
});
