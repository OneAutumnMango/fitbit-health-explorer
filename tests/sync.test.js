const { test } = require('node:test');
const assert = require('node:assert');
const { buildRecords } = require('../sync');

const sampleDashboard = {
  recovery: {
    restingHeartRate: { series: [{ date: '2026-06-22', value: 67 }, { date: '2026-06-21', value: 70 }] },
    hrv: { series: [{ date: '2026-06-22', value: 57.9 }] },
    spo2: { series: [{ date: '2026-06-22', value: 96 }] },
    respiratoryRate: { series: [{ date: '2026-06-22', value: 16.2 }] },
  },
  activity: {
    steps: { series: [{ date: '2026-06-21', value: 3249 }] },
    activeEnergy: { series: [{ date: '2026-06-21', value: 180 }] },
    heartRate: { series: [{ date: '2026-06-21', avg: 75, min: 52, max: 130 }] },
    activeZoneMinutes: { series: [{ date: '2026-06-20', total: 3, fat: 3, cardio: 0, peak: 0 }] },
  },
  sleep: {
    sessions: [
      { start: '2026-06-21T22:43:00Z', end: '2026-06-22T03:17:00Z', durationMin: 274, asleepMin: 256,
        stages: { AWAKE: 24, LIGHT: 161, DEEP: 38, REM: 57 },
        stageTimeline: [
          { type: 'LIGHT', start: '2026-06-21T22:43:00Z', end: '2026-06-21T23:11:00Z', minutes: 28 },
          { type: 'DEEP', start: '2026-06-21T23:11:00Z', end: '2026-06-21T23:34:00Z', minutes: 23 },
        ] },
    ],
  },
  profile: { age: 34 },
};

test('buildRecords merges metrics by date', () => {
  const r = buildRecords(sampleDashboard);
  assert.equal(r['2026-06-22'].restingHr, 67);
  assert.equal(r['2026-06-22'].hrv, 57.9);
  assert.equal(r['2026-06-22'].spo2, 96);
  assert.equal(r['2026-06-22'].respiratoryRate, 16.2);
  assert.equal(r['2026-06-21'].restingHr, 70);
  assert.equal(r['2026-06-21'].steps, 3249);
  assert.equal(r['2026-06-21'].hrAvg, 75);
  assert.equal(r['2026-06-20'].azmTotal, 3);
});

test('buildRecords attributes sleep to wake date with efficiency', () => {
  const r = buildRecords(sampleDashboard);
  const d = r['2026-06-22'];
  assert.equal(d.sleepDurationMin, 274);
  assert.equal(d.sleepAsleepMin, 256);
  assert.equal(d.sleepEfficiency, Math.round((256 / 274) * 100));
  assert.equal(d.sleepStages.REM, 57);
  assert.equal(d.sleepStageTimeline[0].type, 'LIGHT');
});

test('buildRecords tolerates missing/errored metrics', () => {
  const r = buildRecords({ recovery: { hrv: { error: 'nope' } }, activity: {}, sleep: {} });
  assert.deepEqual(r, {});
});

test('sleep lands on the local wake date', () => {
  const r = buildRecords({ sleep: { sessions: [{ start: '2026-06-21T12:00:00Z', end: '2026-06-21T19:00:00Z', durationMin: 420, asleepMin: 400, stages: {} }] } }, { timeZone: 'Pacific/Auckland' });
  assert.ok(r['2026-06-22']);
});
test('longest session wins when a nap shares the date', () => {
  const s = (start, end, d) => ({ start, end, durationMin: d, asleepMin: d, stages: {} });
  const r = buildRecords({ sleep: { sessions: [s('2026-06-22T14:00:00Z', '2026-06-22T14:30:00Z', 30), s('2026-06-21T23:00:00Z', '2026-06-22T06:00:00Z', 420)] } });
  assert.equal(r['2026-06-22'].sleepDurationMin, 420);
});
