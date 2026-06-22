const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DataStore } = require('../data-store');
const { addDays, todayISO } = require('../baselines');
const { buildDashboardFromStore, refreshCachedScoresIfNeeded, computeSyncWindow } = require('../insights');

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

test('refreshCachedScoresIfNeeded computes missing cached scores including bio age', () => {
  const s = freshStore();
  seed(s);
  assert.equal(s.getScoresRange().length, 0);
  const recomputed = refreshCachedScoresIfNeeded(s);
  assert.ok(recomputed > 0);
  const latest = s.getScores('2026-06-22');
  assert.ok(latest && latest.bioAge != null);
  assert.ok(latest.detail && latest.detail.bioAge);
});

// ---- incremental sync window ----
function seedDates(store, fromIso, count) {
  for (let i = 0; i < count; i++) {
    store.upsertDailyMetric(addDays(fromIso, -i), { steps: 1000 + i });
  }
}

test('computeSyncWindow: empty store → full backfill', () => {
  const s = freshStore();
  const w = computeSyncWindow(s);
  assert.equal(w.isBackfill, true);
  assert.equal(w.days, 90);
  assert.equal(w.fetchStart, addDays(todayISO(), -89));
  assert.equal(w.earliestMissing, addDays(todayISO(), -89));
});

test('computeSyncWindow: all present incl today → overlap only', () => {
  const s = freshStore();
  seedDates(s, todayISO(), 90); // today back 90 days
  const w = computeSyncWindow(s);
  assert.equal(w.earliestMissing, null);
  assert.equal(w.days, 3); // OVERLAP_DAYS
  assert.equal(w.fetchStart, addDays(todayISO(), -2));
});

test('computeSyncWindow: missing today → fetches overlap covering today', () => {
  const s = freshStore();
  seedDates(s, addDays(todayISO(), -1), 90); // yesterday back, today missing
  const w = computeSyncWindow(s);
  assert.equal(w.earliestMissing, todayISO());
  assert.equal(w.fetchStart, addDays(todayISO(), -2));
  assert.equal(w.days, 3);
});

test('computeSyncWindow: multi-day gap fetches from first missing day', () => {
  const s = freshStore();
  seedDates(s, addDays(todayISO(), -5), 90); // have up to today-5; today-4..today missing
  const w = computeSyncWindow(s);
  assert.equal(w.earliestMissing, addDays(todayISO(), -4));
  assert.equal(w.fetchStart, addDays(todayISO(), -4));
  assert.equal(w.days, 5);
});
