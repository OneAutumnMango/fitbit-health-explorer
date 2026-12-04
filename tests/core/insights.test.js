const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DataStore } = require('../../src/store/db');
const { addDays } = require('../../src/core/baselines');
const { buildDashboardFromStore, getCachedInsights, getTrends } = require('../../src/core/insights');

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-cache-'));
  return new DataStore({ dir }).init();
}

function seed(store) {
  for (let i = 0; i < 5; i++) {
    const date = addDays('2026-06-22', -i);
    store.upsertDailyMetric(date, {
      restingHr: 65 + i, hrv: 50 - i, spo2: 96, respiratoryRate: 16,
      steps: 4000 + i * 100, activeEnergyKcal: 300, hrAvg: 75, hrMin: 52, hrMax: 130,
      azmTotal: 10, azmFat: 6, azmCardio: 2, azmPeak: 0,
      sleepDurationMin: 460, sleepAsleepMin: 430, sleepEfficiency: 93,
      sleepStages: { DEEP: 80, REM: 110, LIGHT: 240, AWAKE: 30 },
      sleepStageTimeline: [
        { type: 'LIGHT', start: `${date}T22:00:00Z`, end: `${date}T23:00:00Z`, minutes: 60 },
        { type: 'DEEP', start: `${date}T23:00:00Z`, end: `${date}T23:30:00Z`, minutes: 30 },
      ],
      sleepStart: `${date}T22:00:00Z`, sleepEnd: `${date}T06:00:00Z`,
    });
  }
  store.setSetting('device', 'Charge 6');
  store.setSetting('profile', { age: 30 });
  store.setSetting('lastExercise', { workouts: [{ type: 'WALK', start: '2026-06-21T08:00:00Z', durationMin: 30 }] });
}

test('buildDashboardFromStore returns shaped dashboard newest-first', () => {
  const s = freshStore();
  seed(s);
  const d = buildDashboardFromStore(s, 7);
  assert.equal(d.meta.cached, true);
  assert.equal(d.recovery.restingHeartRate.latest.date, '2026-06-22');
  assert.equal(d.recovery.restingHeartRate.latest.value, 65);
  assert.equal(d.recovery.restingHeartRate.latest.device, 'Charge 6');
  // newest-first ordering
  assert.ok(d.recovery.hrv.series[0].date > d.recovery.hrv.series[1].date);
  // activity heart rate shape
  assert.equal(d.activity.heartRate.latest.avg, 75);
  assert.equal(d.activity.heartRate.latest.min, 52);
  // sleep
  assert.equal(d.sleep.latest.durationMin, 460);
  assert.equal(d.sleep.latest.stages.REM, 110);
  assert.equal(d.sleep.latest.stageTimeline[0].type, 'LIGHT');
  // cached workouts
  assert.equal(d.exercise.workouts.length, 1);
});

test('buildDashboardFromStore returns null for empty store', () => {
  const s = freshStore();
  assert.equal(buildDashboardFromStore(s, 7), null);
});

test('buildDashboardFromStore respects day window', () => {
  const s = freshStore();
  seed(s); // 5 days
  const d = buildDashboardFromStore(s, 3);
  assert.ok(d.recovery.restingHeartRate.series.length <= 3);
});

test('reading never computes scores', () => {
  const s = freshStore();
  seed(s);
  assert.deepEqual(getCachedInsights(s).scores, { date: null, today: null, series: [] });
  assert.equal(s.getScoresRange().length, 0);
});

test('getCachedInsights and getTrends read the given store', () => {
  const s = freshStore();
  assert.equal(getCachedInsights(s), null);
  assert.deepEqual(getTrends(s).metrics, []);
  seed(s);
  assert.equal(getCachedInsights(s, { days: 3 }).dashboard.recovery.hrv.series.length, 3);
  assert.equal(getTrends(s, { days: 3 }).metrics.length, 3);
});

test('a date limits insights and trends to the data of that day and before', () => {
  const s = freshStore();
  seed(s); // 2026-06-18 to 2026-06-22
  s.saveScores('2026-06-19', { recovery: 40 });
  s.saveScores('2026-06-22', { recovery: 90 });
  const data = getCachedInsights(s, { date: '2026-06-20', timeZone: 'UTC' });
  assert.equal(data.dashboard.recovery.hrv.latest.date, '2026-06-20');
  assert.equal(data.compare.date, '2026-06-20');
  assert.equal(data.scores.date, '2026-06-19');
  assert.equal(data.scores.series.length, 1);
  const trends = getTrends(s, { days: 2, date: '2026-06-20', timeZone: 'UTC' });
  assert.deepEqual(trends.range, { start: '2026-06-19', end: '2026-06-20', days: 2 });
  assert.deepEqual(trends.scores.map((r) => r.date), ['2026-06-19']);
  assert.equal(getCachedInsights(s, { date: '2026-06-01', timeZone: 'UTC' }), null);
  assert.equal(buildDashboardFromStore(s, 7, { date: '2026-06-01' }), null);
});

// The day after the newest resting heart rate of these cases.
const NOW = new Date('2026-06-23T12:00:00Z');

test('insights carry the vitals watch up to the shown date', () => {
  const s = freshStore();
  for (let i = 0; i < 12; i++) {
    s.upsertDailyMetric(addDays('2026-06-22', -i), { restingHr: i < 2 ? 70 : 60 });
  }
  assert.equal(getCachedInsights(s, { now: NOW, timeZone: 'UTC' }).vitals.level, 'alert');
  const past = getCachedInsights(s, { date: '2026-06-20', timeZone: 'UTC' }).vitals;
  assert.equal(past.date, '2026-06-20');
  assert.equal(past.level, 'normal');
});

test('the vitals watch ends on the newest data, and is null without a dashboard', () => {
  const s = freshStore();
  for (let i = 0; i < 10; i++) s.upsertDailyMetric(addDays('2026-06-22', -i), { restingHr: 60 });
  s.upsertDailyMetric('2026-06-25', { steps: 100 });
  assert.equal(getCachedInsights(s, { now: NOW, timeZone: 'UTC' }).vitals, null);
  const empty = freshStore();
  empty.upsertIrn([{ id: 'n', start: '2026-03-02T00:00:00Z', end: null, windows: [] }]);
  assert.equal(getCachedInsights(empty, { now: new Date('2026-03-03T12:00:00Z') }).vitals, null);
});

test('an old alert is not current when a sample is newer than the daily records', () => {
  const s = freshStore();
  for (let i = 0; i < 12; i++) {
    s.upsertDailyMetric(addDays('2026-06-22', -i), { restingHr: i < 2 ? 70 : 60 });
  }
  s.upsertStepMinutes([{ minute: '2026-06-25T10:00:00Z', steps: 5 }]);
  for (const date of [undefined, '2026-06-25', '2026-07-01']) {
    assert.equal(getCachedInsights(s, { date, now: NOW, timeZone: 'UTC' }).vitals, null);
  }
  assert.equal(getCachedInsights(s, { date: '2026-06-22', timeZone: 'UTC' }).vitals.level, 'alert');
});

test('after a total sync gap the latest view has no vitals; a picked date keeps them', () => {
  const s = freshStore();
  for (let i = 0; i < 12; i++) {
    s.upsertDailyMetric(addDays('2026-06-22', -i), { restingHr: i < 2 ? 70 : 60 });
  }
  const vitals = (now, fields) => getCachedInsights(s, { now: new Date(now), timeZone: 'UTC', ...fields }).vitals;
  assert.equal(vitals('2026-06-22T12:00:00Z').level, 'alert');
  assert.equal(vitals('2026-06-23T23:59:00Z').level, 'alert'); // yesterday is current
  assert.equal(vitals('2026-06-24T00:00:00Z'), null);
  assert.equal(vitals('2026-07-20T12:00:00Z'), null);
  assert.equal(vitals('2026-07-20T12:00:00Z', { date: '2026-06-22' }).level, 'alert');
  // A date after all data is the latest view.
  assert.equal(vitals('2026-07-20T12:00:00Z', { date: '2026-07-01' }), null);
  // Yesterday by the user's clock, not by UTC.
  assert.equal(vitals('2026-06-24T03:00:00Z', { timeZone: 'America/New_York' }).level, 'alert');
});
