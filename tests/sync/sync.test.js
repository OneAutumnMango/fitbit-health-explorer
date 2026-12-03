const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DataStore } = require('../../src/store/db');
const { addDays, todayISO } = require('../../src/core/baselines');
const { buildRecords, computeSyncWindow, runSync } = require('../../src/sync/sync');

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

function freshStore() {
  return new DataStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-sync-')) }).init();
}

test('computeSyncWindow: never synced -> 90 days', () => {
  assert.equal(computeSyncWindow(freshStore(), { today: '2026-06-22' }).days, 90);
});
test('computeSyncWindow: synced today with no rows (tracker not worn) -> 3 days', () => {
  const s = freshStore();
  s.setSyncState({ lastSyncedDate: '2026-06-22' });
  assert.equal(computeSyncWindow(s, { today: '2026-06-22' }).fetchStart, '2026-06-20');
});
test('computeSyncWindow: offline for days -> from last synced, capped at 90', () => {
  const s = freshStore();
  s.setSyncState({ lastSyncedDate: '2026-06-10' });
  assert.equal(computeSyncWindow(s, { today: '2026-06-22' }).days, 13);
  s.setSyncState({ lastSyncedDate: '2025-01-01' });
  assert.equal(computeSyncWindow(s, { today: '2026-06-22' }).days, 90);
});

const METRICS = {
  recovery: ['restingHeartRate', 'hrv', 'spo2', 'respiratoryRate'],
  activity: ['steps', 'activeEnergy', 'heartRate', 'activeZoneMinutes'],
};
function dashboard({ errored = [] } = {}) {
  const today = todayISO();
  const metric = (name, value) => (errored.includes(name) ? { error: 'x' } : value);
  const group = (names) => Object.fromEntries(names.map((n) =>
    [n, metric(n, { series: n === 'hrv' ? [{ date: today, value: 50 }] : [] })]));
  return {
    profile: metric('profile', { age: 30 }),
    recovery: group(METRICS.recovery),
    activity: group(METRICS.activity),
    sleep: metric('sleep', { sessions: [] }),
    exercise: metric('exercise', { workouts: [] }),
  };
}
const ALL = [...METRICS.recovery, ...METRICS.activity, 'profile', 'sleep', 'exercise'];
function fakeHealth(dash, timeZone = null) {
  const calls = { zone: 0, dash: [] };
  return {
    calls,
    getTimeZone: async () => { calls.zone++; return timeZone; },
    getDashboard: async (opts) => { calls.dash.push(opts); return dash; },
  };
}

test('runSync: a failed metric is reported and the window is fetched again', async () => {
  const s = freshStore();
  const r = await runSync({ store: s, accessToken: 't', health: fakeHealth(dashboard({ errored: ['steps'] })) });
  assert.deepEqual(r.failed, ['steps']);
  assert.equal(s.getDailyMetric(todayISO()).hrv, 50);
  assert.equal(s.getSyncState().lastSyncedDate, null);
  assert.ok(s.getSyncState().lastSyncAt);
});
test('runSync: success records today and computes scores', async () => {
  const s = freshStore();
  const r = await runSync({ store: s, accessToken: 't', health: fakeHealth(dashboard()) });
  assert.deepEqual(r, { datesWritten: 1, failed: [] });
  assert.equal(s.getSyncState().lastSyncedDate, todayISO());
  assert.ok(s.getScores(todayISO()));
});
test('runSync: everything failing throws and writes nothing', async () => {
  const s = freshStore();
  const health = fakeHealth(dashboard({ errored: ALL }), 'Europe/London');
  await assert.rejects(runSync({ store: s, accessToken: 't', health }), /x/);
  assert.deepEqual(s.getAllMetrics(), []);
  assert.equal(s.getSyncState().lastSyncAt, null);
  assert.equal(s.getSetting('timeZone'), undefined);
});
test('runSync: time zone is fetched and stored unless configured', async () => {
  const s = freshStore();
  const fetched = fakeHealth(dashboard(), 'Europe/London');
  await runSync({ store: s, accessToken: 't', health: fetched });
  assert.equal(s.getSetting('timeZone'), 'Europe/London');
  assert.equal(fetched.calls.dash[0].timeZone, 'Europe/London');

  const absent = fakeHealth(dashboard(), null);
  await runSync({ store: s, accessToken: 't', health: absent });
  assert.equal(absent.calls.dash[0].timeZone, 'Europe/London');

  const configured = fakeHealth(dashboard(), 'Europe/London');
  await runSync({ store: s, accessToken: 't', health: configured, timeZone: 'Pacific/Auckland' });
  assert.equal(configured.calls.zone, 0);
  assert.equal(configured.calls.dash[0].timeZone, 'Pacific/Auckland');
});
test('runSync: a nap older than the window does not replace a stored night', async () => {
  const s = freshStore();
  const old = addDays(todayISO(), -6);
  s.upsertDailyMetric(old, { sleepDurationMin: 420 });
  s.setSyncState({ lastSyncedDate: todayISO() });
  const dash = dashboard();
  dash.sleep = { sessions: [{ start: `${old}T13:00:00Z`, end: `${old}T13:30:00Z`, durationMin: 30, asleepMin: 30, stages: {} }] };
  await runSync({ store: s, accessToken: 't', health: fakeHealth(dash) });
  assert.equal(s.getDailyMetric(old).sleepDurationMin, 420);
});
