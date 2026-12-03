const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DataStore } = require('../../src/store/db');

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-store-'));
  return new DataStore({ dir }).init();
}

test('initializes with default settings', () => {
  const s = freshStore();
  assert.equal(s.getSetting('baselineWindowDays'), 30);
  assert.ok(s.getSettings().scoreWeights.recovery.hrv > 0);
});

test('upserts and merges daily metrics', () => {
  const s = freshStore();
  s.upsertDailyMetric('2026-06-22', { restingHr: 67, hrv: 57.9 });
  s.upsertDailyMetric('2026-06-22', { spo2: 96 });
  const m = s.getDailyMetric('2026-06-22');
  assert.equal(m.restingHr, 67);
  assert.equal(m.hrv, 57.9);
  assert.equal(m.spo2, 96);
  assert.equal(m.date, '2026-06-22');
});

test('bulk upsert + range query sorted ascending', () => {
  const s = freshStore();
  s.upsertManyDailyMetrics({
    '2026-06-20': { steps: 3844 },
    '2026-06-22': { steps: 3249 },
    '2026-06-21': { steps: 5000 },
  });
  const range = s.getMetricsRange('2026-06-20', '2026-06-22');
  assert.deepEqual(range.map((m) => m.date), ['2026-06-20', '2026-06-21', '2026-06-22']);
});

test('saves and reads scores', () => {
  const s = freshStore();
  s.saveScores('2026-06-22', { recovery: 72, strain: 8.4 });
  assert.equal(s.getScores('2026-06-22').recovery, 72);
});

test('persists across instances', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-store-'));
  const a = new DataStore({ dir }).init();
  a.upsertDailyMetric('2026-06-22', { hrv: 50 });
  a.setSetting('maxHeartRate', 186);
  const b = new DataStore({ dir }).init();
  assert.equal(b.getDailyMetric('2026-06-22').hrv, 50);
  assert.equal(b.getSetting('maxHeartRate'), 186);
});

test('sync state bookkeeping', () => {
  const s = freshStore();
  s.setSyncState({ lastSyncedDate: '2026-06-22' });
  assert.equal(s.getSyncState().lastSyncedDate, '2026-06-22');
});

test('data lives in health.db', () => {
  const s = freshStore(); s.upsertDailyMetric('2026-06-22', { hrv: 50 });
  assert.ok(fs.existsSync(path.join(s.dir, 'health.db')));
});
test('bulk upsert is atomic', () => {
  const s = freshStore();
  assert.throws(() => s.upsertManyDailyMetrics({ '2026-06-20': { steps: 1 }, '2026-06-21': { steps: 1n } }));
  assert.equal(s.getDailyMetric('2026-06-20'), null);
});
test('same date twice does not duplicate', () => {
  const s = freshStore();
  s.upsertDailyMetric('2026-06-22', { steps: 1 }); s.upsertDailyMetric('2026-06-22', { steps: 2 });
  assert.deepEqual(s.getAllMetrics().map((m) => m.steps), [2]);
});
