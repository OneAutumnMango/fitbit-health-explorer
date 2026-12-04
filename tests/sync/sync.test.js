const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DataStore } = require('../../src/store/db');
const parsers = require('../../src/google/parsers');
const { addDays, todayISO } = require('../../src/core/baselines');
const { buildRecords, computeSyncWindow, runSync, storeDashboard, isPermanent } = require('../../src/sync/sync');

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
test('runSync: stores the effective zone and rescores only the dates that can change', async () => {
  const s = freshStore();
  const configured = fakeHealth(dashboard(), 'Europe/London');
  await runSync({ store: s, accessToken: 't', health: configured, timeZone: 'Pacific/Auckland' });
  assert.equal(s.getSetting('timeZone'), 'Pacific/Auckland');

  const old = addDays(todayISO(), -200);
  s.upsertDailyMetric(old, { steps: 1 });
  s.saveScores(old, { recovery: 1 });
  await runSync({ store: s, accessToken: 't', health: configured, timeZone: 'Pacific/Auckland' });
  assert.equal(s.getScores(old).recovery, 1);
  // A new zone moves day boundaries, so everything is rescored.
  await runSync({ store: s, accessToken: 't', health: configured, timeZone: 'UTC' });
  assert.equal(s.getScores(old).recovery, null);
});
test('runSync: runs again with heart rate rows as the parser makes them', async () => {
  const s = freshStore();
  const rows = parsers.heartRateMinutes([
    { heartRate: { sampleTime: { physicalTime: '2026-06-22T09:15:42Z' }, beatsPerMinute: '120' } },
  ]);
  const x = extraHealth({ results: { heartRate: rows } });
  await sync(s, x.health);
  await sync(s, x.health); // same profile, so only a range is rescored
  assert.equal(s.getScores('2026-06-22').detail.load.minutes, 1);
});
test('runSync: the first stored zone rescores everything unless it is UTC', async () => {
  for (const [zone, expected] of [['Pacific/Auckland', null], ['UTC', 1]]) {
    const s = freshStore();
    const old = addDays(todayISO(), -200);
    s.upsertDailyMetric(old, { steps: 1 });
    s.saveScores(old, { recovery: 1 });
    s.setSetting('profile', { age: 30 });
    await runSync({ store: s, accessToken: 't', health: fakeHealth(dashboard(), zone) });
    assert.equal(s.getScores(old).recovery, expected, zone);
  }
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

// ---- permanent refusals, sleep sessions ----
const NOW = new Date('2026-06-22T12:00:30Z');
const refusal = (status) => Object.assign(new Error(`HTTP ${status}`), { status });
const night = (date, extra = {}) => ({
  start: `${addDays(date, -1)}T23:00:00Z`, end: `${date}T06:00:00Z`, durationMin: 420, asleepMin: 400, stages: {}, ...extra,
});
const nap = (date, extra = {}) => ({
  start: `${date}T09:00:00Z`, end: `${date}T11:00:00Z`, durationMin: 120, asleepMin: 110, stages: {}, ...extra,
});

test('isPermanent: only 400, 403 and 404', () => {
  assert.deepEqual([400, 403, 404, 401, 429, 500, undefined].map((status) => isPermanent({ status })),
    [true, true, true, false, false, false, false]);
});

test('runSync: a permanently refused metric is reported but does not hold the sync date', async () => {
  for (const status of [400, 403, 404]) {
    const s = freshStore();
    const dash = dashboard();
    dash.activity.steps = { error: 'no', status };
    const r = await runSync({ store: s, accessToken: 't', health: fakeHealth(dash), now: NOW });
    assert.deepEqual(r.failed, ['steps']);
    assert.equal(s.getSyncState().lastSyncedDate, '2026-06-22');
  }
  const s = freshStore();
  const dash = dashboard();
  dash.activity.steps = { error: 'busy', status: 429 };
  await runSync({ store: s, accessToken: 't', health: fakeHealth(dash), now: NOW });
  assert.equal(s.getSyncState().lastSyncedDate, null);
});

test('storeDashboard: sleep sessions are stored and the main one fills the day', () => {
  const s = freshStore();
  const dash = { sleep: { sessions: [night('2026-06-22'), nap('2026-06-22', { main: true })] } };
  const dates = storeDashboard(s, dash, { timeZone: 'UTC', from: '2026-06-20' });
  assert.deepEqual(dates, ['2026-06-22']);
  assert.equal(s.getSleepSessions('2026-06-22', '2026-06-22').length, 2);
  assert.equal(s.getDailyMetric('2026-06-22').sleepDurationMin, 120);
});

test('storeDashboard: without a main session the longest non-nap wins, else the longest', () => {
  const s = freshStore();
  const sessions = [
    nap('2026-06-21', { nap: true, durationMin: 500 }), night('2026-06-21', { durationMin: 300 }),
    nap('2026-06-22', { nap: true }),
    nap('2026-06-22', { nap: true, start: '2026-06-22T14:00:00Z', end: '2026-06-22T14:30:00Z', durationMin: 30 }),
  ];
  storeDashboard(s, { sleep: { sessions } }, { from: '2026-06-20' });
  assert.equal(s.getDailyMetric('2026-06-21').sleepDurationMin, 300);
  assert.equal(s.getDailyMetric('2026-06-22').sleepDurationMin, 120);
});

test('storeDashboard: the day uses stored sessions and dates outside the range are left alone', () => {
  const s = freshStore();
  s.upsertSleepSessions([night('2026-06-22', { main: true })], 'UTC');
  s.upsertDailyMetric('2026-06-18', { sleepDurationMin: 400 });
  storeDashboard(s, { sleep: { sessions: [nap('2026-06-22', { nap: true }), nap('2026-06-18')] } },
    { from: '2026-06-20', to: '2026-06-22' });
  assert.equal(s.getDailyMetric('2026-06-22').sleepDurationMin, 420);
  assert.equal(s.getDailyMetric('2026-06-18').sleepDurationMin, 400);
  assert.equal(s.getSleepSessions('2026-06-18', '2026-06-18').length, 1);
});

// ---- extra data types ----
const HOUR = 3600000;
function fakeFetchers({ fail = {}, results = {} } = {}) {
  const calls = [];
  const names = ['heartRate', 'steps', 'spo2', 'totals', 'skinTemperature', 'workouts', 'body', 'ecg', 'irregularRhythm', 'device', 'vo2Max', 'bodyFat',
    'hrvSamples', 'respiratorySleep', 'hrZones', 'zoneTime'];
  const fetchers = Object.fromEntries(names.map((name) => [name, async (...args) => {
    calls.push([name, ...args]);
    const error = typeof fail[name] === 'function' ? fail[name](...args) : fail[name];
    if (error) throw error;
    const value = results[name];
    if (typeof value === 'function') return value(...args);
    return value ?? (name === 'device' ? null : []);
  }]));
  const argsOf = (name) => calls.filter(([n]) => n === name).map(([, ...args]) => args);
  return { fetchers, argsOf };
}
function extraHealth(options) {
  const fake = fakeFetchers(options);
  const tokens = [];
  const health = { ...fakeHealth(dashboard()), createFetchers: (token) => { tokens.push(token); return fake.fetchers; } };
  return { health, tokens, ...fake };
}
const sync = (store, health, now = NOW) => runSync({ store, accessToken: 't', health, now });

test('runSync: extra types are fetched over their ranges and stored', async () => {
  const s = freshStore();
  s.setSyncState({ lastSyncedDate: '2026-06-22' });
  const x = extraHealth({ results: {
    totals: [{ date: '2026-06-21', distanceM: 2000, totalKcal: 2100, sedentaryMin: 600, activeMinutes: { LIGHT: 5 } }],
    skinTemperature: [{ date: '2026-06-21', skinTempC: 34.1, skinTempBaselineC: 34 }],
    workouts: [{ id: 'w', start: '2026-06-21T10:00:00Z' }],
    body: [{ ts: '2026-06-01T08:00:00Z', weightKg: 70, heightCm: null }],
    ecg: [{ id: 'e', start: '2026-06-21T10:00:00Z' }],
    irregularRhythm: [{ id: 'i', start: '2026-06-21T10:00:00Z' }],
    device: { name: 'Charge 6' },
    vo2Max: [{ date: '2026-06-20', vo2MaxDevice: 41 }, { date: '2026-06-21', vo2MaxDevice: 42.5 }],
    bodyFat: [{ date: '2026-04-01', bodyFatPct: 19 }, { date: '2026-06-21', bodyFatPct: 18.4 }],
  } });
  const r = await sync(s, x.health);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(x.tokens, ['t']);
  for (const name of ['totals', 'skinTemperature', 'workouts']) {
    assert.deepEqual(x.argsOf(name), [['2026-06-20', '2026-06-23']], name);
  }
  assert.deepEqual(x.argsOf('body'), [['2026-03-25', '2026-06-23']]);
  assert.deepEqual(x.argsOf('vo2Max'), [['2026-06-20', '2026-06-23']]);
  assert.deepEqual(x.argsOf('bodyFat'), [['2026-03-25', '2026-06-23']]);
  assert.equal(s.getDailyMetric('2026-06-20').vo2MaxDevice, 41);
  assert.equal(s.getDailyMetric('2026-06-21').vo2MaxDevice, 42.5);
  assert.equal(s.getDailyMetric('2026-06-21').bodyFatPct, 18.4);
  assert.equal(s.getDailyMetric('2026-04-01').bodyFatPct, 19);
  assert.equal('vo2MaxDevice' in s.getDailyMetric('2026-04-01'), false);
  assert.equal(x.argsOf('ecg')[0][0], '2026-06-20');
  const day = s.getDailyMetric('2026-06-21');
  assert.equal(day.distanceM, 2000);
  assert.deepEqual(day.activeMinutes, { LIGHT: 5 });
  assert.equal(day.skinTempC, 34.1);
  assert.equal(day.skinTempBaselineC, 34);
  assert.equal(s.countWorkouts(), 1);
  assert.equal(s.getBody().length, 1);
  assert.equal(s.getEcg().length, 1);
  assert.equal(s.getIrn().length, 1);
  assert.deepEqual(s.getSetting('tracker'), { name: 'Charge 6' });
  assert.ok(s.getScores('2026-06-21'));
});

test('runSync: one extra type failing does not stop the others', async () => {
  const names = {
    totals: 'totals', skinTemperature: 'skinTemperature', workouts: 'workouts', body: 'body', ecg: 'ecg',
    irregularRhythm: 'irregularRhythm', device: 'device', vo2Max: 'vo2Max', bodyFat: 'bodyFat',
    heartRate: 'heartRateSamples',
    steps: 'stepSamples', spo2: 'spo2Samples', hrvSamples: 'hrvSamples',
    respiratorySleep: 'respiratorySleep', hrZones: 'hrZones', zoneTime: 'zoneTime',
  };
  for (const [method, label] of Object.entries(names)) {
    const s = freshStore();
    const x = extraHealth({ fail: { [method]: refusal(500) } });
    const r = await sync(s, x.health);
    assert.deepEqual(r.failed, [label]);
    for (const other of Object.keys(names)) assert.ok(x.argsOf(other).length, `${other} after ${method}`);
    assert.equal(s.getSyncState().lastSyncedDate, null, label);
  }
});

test('runSync: a permanently refused extra type does not hold the sync date', async () => {
  const s = freshStore();
  const r = await sync(s, extraHealth({ fail: { ecg: refusal(403) } }).health);
  assert.deepEqual(r.failed, ['ecg']);
  assert.equal(s.getSyncState().lastSyncedDate, '2026-06-22');
});

test('runSync: a refused VO2 max or body fat is listed and the sync date advances', async () => {
  for (const name of ['vo2Max', 'bodyFat']) {
    for (const status of [400, 403, 404]) {
      const s = freshStore();
      const r = await sync(s, extraHealth({ fail: { [name]: refusal(status) } }).health);
      assert.deepEqual(r.failed, [name]);
      assert.equal(s.getSyncState().lastSyncedDate, '2026-06-22', `${name} ${status}`);
    }
  }
});

// ---- intraday samples ----
const hrRow = (minute) => ({ minute, avg: 60, min: 60, max: 60, n: 1 });
const refreshed = (s) => s.setSyncState({ intradayRefreshed: '2026-06-22' });

test('intraday: with nothing stored and no refresh due, starts at local yesterday', async () => {
  const s = freshStore();
  refreshed(s);
  const x = extraHealth();
  await runSync({ store: s, accessToken: 't', health: x.health, now: NOW, timeZone: 'Pacific/Auckland' });
  // NOW is 2026-06-23 00:00 in Auckland, so the refresh is due again there.
  assert.equal(x.argsOf('heartRate')[0][0], '2026-06-20T12:00:00.000Z');

  const t = freshStore();
  refreshed(t);
  const y = extraHealth();
  await sync(t, y.health);
  assert.deepEqual(y.argsOf('steps'), [
    ['2026-06-21T00:00:00.000Z', '2026-06-22T00:00:00.000Z'],
    ['2026-06-22T00:00:00.000Z', '2026-06-22T12:00:30.000Z'],
  ]);
});

test('intraday: resumes two hours before the newest sample, floored to the minute', async () => {
  const s = freshStore();
  refreshed(s);
  s.upsertSpo2([{ ts: '2026-06-22T09:15:42Z', value: 96 }]);
  const x = extraHealth();
  await sync(s, x.health);
  assert.deepEqual(x.argsOf('spo2'), [['2026-06-22T07:15:00.000Z', '2026-06-22T12:00:30.000Z']]);
});

test('intraday: once a day re-fetches from two days ago, without leaving a gap', async () => {
  const s = freshStore();
  s.upsertHrMinutes([hrRow('2026-06-22T11:00Z')]);
  s.upsertStepMinutes([{ minute: '2026-06-17T11:00Z', steps: 5 }]);
  const x = extraHealth();
  await sync(s, x.health);
  assert.equal(x.argsOf('heartRate')[0][0], '2026-06-20T00:00:00.000Z');
  assert.equal(x.argsOf('steps')[0][0], '2026-06-17T09:00:00.000Z');
  const chunks = x.argsOf('steps');
  chunks.forEach(([from, to], i) => {
    assert.ok(Date.parse(to) - Date.parse(from) <= 24 * HOUR);
    if (i) assert.equal(from, chunks[i - 1][1]);
  });
  assert.equal(chunks.at(-1)[1], NOW.toISOString());
  assert.equal(s.getSyncState().intradayRefreshed, '2026-06-22');

  const again = extraHealth();
  await sync(s, again.health);
  assert.equal(again.argsOf('heartRate')[0][0], '2026-06-22T09:00:00.000Z');
});

test('intraday: each chunk is stored before the next, and a failure keeps the refresh due', async () => {
  const s = freshStore();
  const x = extraHealth({
    fail: { heartRate: (from) => (from.startsWith('2026-06-21') ? refusal(500) : null) },
    results: { heartRate: (from) => [hrRow(`${from.slice(0, 16)}Z`)] },
  });
  const r = await sync(s, x.health);
  assert.deepEqual(r.failed, ['heartRateSamples']);
  assert.equal(x.argsOf('heartRate').length, 2);
  assert.equal(s.newestSample('hr'), '2026-06-20T00:00Z');
  assert.equal(s.getSyncState().intradayRefreshed, undefined);
});

// ---- intraday marks ----
const at = (iso) => new Date(iso).getTime();

test('intraday: records how far each type was fetched, also after a partial fetch', async () => {
  const s = freshStore();
  await sync(s, extraHealth({ fail: { heartRate: (from) => (from.startsWith('2026-06-21') ? refusal(500) : null) } }).health);
  assert.deepEqual(s.getSyncState().intradayMarks, {
    hr: '2026-06-21T00:00:00.000Z', steps: NOW.toISOString(), spo2: NOW.toISOString(), hrvSample: NOW.toISOString(),
  });
});

test('intraday: a silent sensor is re-read for at most 7 days before its mark', async () => {
  const s = freshStore();
  refreshed(s);
  s.setSyncState({ intradayMarks: { spo2: '2026-06-22T11:00:30.000Z' } });
  s.upsertSpo2([{ ts: '2026-01-01T09:15:42Z', value: 96 }]);
  const x = extraHealth();
  await sync(s, x.health);
  assert.equal(x.argsOf('spo2')[0][0], '2026-06-15T11:00:00.000Z');
  assert.equal(x.argsOf('spo2').length, 8);
});

test('intraday: after weeks offline it still catches up from the newest sample', async () => {
  const s = freshStore();
  refreshed(s);
  s.setSyncState({ intradayMarks: { hr: '2026-06-01T10:00:00.000Z' } });
  s.upsertHrMinutes([hrRow('2026-06-01T09:00Z')]);
  const x = extraHealth();
  await sync(s, x.health);
  assert.equal(x.argsOf('heartRate')[0][0], '2026-06-01T07:00:00.000Z');
});

test('intraday: with no samples, starts at the earlier of yesterday and the mark less 2 hours', async () => {
  const s = freshStore();
  refreshed(s);
  s.setSyncState({ intradayMarks: { hr: '2026-06-10T10:00:30.000Z', steps: '2026-06-22T11:00:00.000Z' } });
  const x = extraHealth();
  await sync(s, x.health);
  assert.equal(x.argsOf('heartRate')[0][0], '2026-06-10T08:00:00.000Z');
  assert.equal(x.argsOf('steps')[0][0], '2026-06-21T00:00:00.000Z');
});

test('intraday: a permanently refused type counts as done for the daily re-fetch', async () => {
  const s = freshStore();
  const r = await sync(s, extraHealth({ fail: { spo2: refusal(403) } }).health);
  assert.deepEqual(r.failed, ['spo2Samples']);
  assert.equal(s.getSyncState().intradayRefreshed, '2026-06-22');
  assert.equal(s.getSyncState().lastSyncedDate, '2026-06-22');
  assert.equal(s.getSyncState().intradayMarks.spo2, undefined);
});

test('intraday: a 25-hour day is covered by contiguous chunks of at most 24 hours', async () => {
  const s = freshStore();
  const now = new Date('2026-10-27T12:00:00Z');
  const x = extraHealth();
  await runSync({ store: s, accessToken: 't', health: x.health, now, timeZone: 'Europe/London' });
  const chunks = x.argsOf('heartRate');
  assert.equal(chunks[0][0], '2026-10-24T23:00:00.000Z');
  assert.equal(chunks.at(-1)[1], now.toISOString());
  chunks.forEach(([from, to], i) => {
    assert.ok(at(to) > at(from) && at(to) - at(from) <= 24 * HOUR);
    if (i) assert.equal(from, chunks[i - 1][1]);
  });
});

const slept = (start, end, extra = {}) => ({
  start, end, durationMin: 420, asleepMin: 400, stages: {}, stageTimeline: [], main: true, ...extra,
});

test('a time zone change moves stored sleep to the new local dates', async () => {
  const s = freshStore();
  const session = slept('2026-06-10T04:00:00Z', '2026-06-10T11:00:00Z');
  storeDashboard(s, { sleep: { sessions: [session] } }, { timeZone: 'UTC', from: '2026-06-01' });
  s.setSetting('timeZone', 'UTC');
  await runSync({ store: s, accessToken: 't', health: fakeHealth(dashboard()), timeZone: 'Pacific/Auckland' });
  await runSync({ store: s, accessToken: 't', health: fakeHealth(dashboard()), timeZone: 'Pacific/Honolulu' });
  const moved = s.getSleepSessions().find((x) => x.start === session.start);
  assert.equal(moved.date, '2026-06-10');
  await runSync({ store: s, accessToken: 't', health: fakeHealth(dashboard()), timeZone: 'Pacific/Auckland' });
  assert.equal(s.getSleepSessions().find((x) => x.start === session.start).date, '2026-06-10');
  // 11:00 UTC is already the next day in Kiritimati (UTC+14).
  await runSync({ store: s, accessToken: 't', health: fakeHealth(dashboard()), timeZone: 'Pacific/Kiritimati' });
  assert.equal(s.getSleepSessions().find((x) => x.start === session.start).date, '2026-06-11');
  assert.equal(s.getDailyMetric('2026-06-10').sleepDurationMin, null);
  assert.equal(s.getDailyMetric('2026-06-11').sleepDurationMin, 420);
});

test('a sleep revision that moves to another date clears the old day', () => {
  const s = freshStore();
  const options = { timeZone: 'UTC', from: '2026-06-11' };
  storeDashboard(s, { sleep: { sessions: [slept('2026-06-10T16:00:00Z', '2026-06-10T23:30:00Z')] } }, { timeZone: 'UTC', from: '2026-06-10' });
  assert.equal(s.getDailyMetric('2026-06-10').sleepDurationMin, 420);
  const dates = storeDashboard(s, { sleep: { sessions: [slept('2026-06-10T17:00:00Z', '2026-06-11T00:30:00Z')] } }, options);
  assert.equal(s.getDailyMetric('2026-06-10').sleepDurationMin, null);
  assert.equal(s.getDailyMetric('2026-06-10').sleepStart, null);
  assert.equal(s.getDailyMetric('2026-06-11').sleepDurationMin, 420);
  assert.ok(dates.includes('2026-06-10'));
});

test('after more than 90 days offline the gap is noted once for the history fetch', async () => {
  const s = freshStore();
  s.setSyncState({ lastSyncedDate: '2026-01-01' });
  const now = new Date('2026-06-22T12:00:00Z');
  const dash = dashboard();
  await runSync({ store: s, accessToken: 't', health: fakeHealth(dash), now, timeZone: 'UTC' });
  assert.deepEqual(s.getSyncState().gap, { from: '2026-01-01', to: '2026-03-25' });
  // A later run that still has the same last sync date does not start it again.
  s.setSyncState({ gap: null, lastSyncedDate: '2026-01-01' });
  await runSync({ store: s, accessToken: 't', health: fakeHealth(dash), now, timeZone: 'UTC' });
  assert.equal(s.getSyncState().gap, null);
});

test('another Google account starts the history fetch and sync over', async () => {
  const s = freshStore();
  const as = (id) => ({ ...fakeHealth(dashboard()), getAccountId: async () => id });
  const run = (id) => runSync({ store: s, accessToken: 't', health: as(id), timeZone: 'UTC' });
  await run('one');
  const kept = { daily: { cursor: '2025-01-01' } };
  s.setSyncState({ backfill: kept, intradayMarks: { hr: '2026-01-01T00:00:00.000Z' }, gap: { from: 'a', to: 'b' } });
  await run('one');
  assert.deepEqual(s.getSyncState().backfill, kept);
  await run(null); // unknown: nothing is assumed
  assert.deepEqual(s.getSyncState().backfill, kept);
  s.setSyncState({ lastSyncedDate: '2025-01-01' });
  await run('two');
  assert.equal(s.getSyncState().backfill, null);
  assert.equal(s.getSyncState().gap, null);
  assert.equal(s.getSyncState().account, 'two');
});

test('the gap end follows the window while syncs stay incomplete', async () => {
  const s = freshStore();
  s.setSyncState({ lastSyncedDate: '2026-01-01' });
  const health = fakeHealth(dashboard({ errored: ['steps'] }));
  const run = (day) => runSync({ store: s, accessToken: 't', health, now: new Date(`${day}T12:00:00Z`), timeZone: 'UTC' });
  await run('2026-06-22');
  await run('2026-06-25');
  assert.deepEqual(s.getSyncState().gap, { from: '2026-01-01', to: '2026-03-28' });
  s.setSyncState({ gap: null }); // the history fetch finished it
  await run('2026-06-25');
  assert.equal(s.getSyncState().gap, null);
  await run('2026-06-27');
  assert.deepEqual(s.getSyncState().gap, { from: '2026-03-28', to: '2026-03-30' });
});

test('a full rescore that fails keeps the fetches going and is retried by the next sync', async (t) => {
  t.mock.method(console, 'log', () => {});
  const s = freshStore();
  const old = addDays(todayISO(), -200);
  s.upsertDailyMetric(old, { steps: 1 });
  s.saveScores(old, { recovery: 1 });
  let fetched = 0;
  const health = {
    ...fakeHealth(dashboard()),
    createFetchers: () => new Proxy({}, { get: () => async () => { fetched++; return []; } }),
  };
  const save = s.saveScores;
  s.saveScores = () => { s.saveScores = save; throw new Error('disk full'); };
  const run = () => runSync({ store: s, accessToken: 't', health, timeZone: 'Pacific/Auckland' });
  await run();
  assert.ok(fetched > 0);
  assert.equal(s.getScores(old).recovery, 1);
  await run();
  assert.equal(s.getScores(old).recovery, null);
  assert.equal(s.getSyncState().rescorePending, false);
});

test('sleepSession reads the minutes to fall asleep and after waking, keeping zero', () => {
  const parsed = (summary) => parsers.sleepSession({ sleep: { interval: {}, summary } });
  const s = parsed({ minutesToFallAsleep: '12', minutesAfterWakeUp: '0' });
  assert.equal(s.toSleepMin, 12);
  assert.equal(s.afterWakeMin, 0);
  for (const summary of [undefined, {}, { minutesToFallAsleep: '', minutesAfterWakeUp: 'soon' }]) {
    const none = parsed(summary);
    assert.equal(none.toSleepMin, null);
    assert.equal(none.afterWakeMin, null);
  }
});

test('buildRecords copies HRV, SpO2 and sleep detail into the date', () => {
  const r = buildRecords({
    recovery: {
      hrv: { series: [{ date: '2026-06-22', value: 40, extra: { hrvDeepRmssd: 55, hrvEntropy: 0, nonRemHr: 52 } }] },
      spo2: { series: [{ date: '2026-06-22', value: 97, extra: { spo2Low: 94, spo2High: 99 } }] },
    },
    sleep: { sessions: [{ ...sampleDashboard.sleep.sessions[0], toSleepMin: 12, afterWakeMin: 0 }] },
  });
  const d = r['2026-06-22'];
  assert.deepEqual(
    [d.hrv, d.hrvDeepRmssd, d.hrvEntropy, d.nonRemHr, d.spo2, d.spo2Low, d.spo2High, d.sleepToSleepMin, d.sleepAfterWakeMin],
    [40, 55, 0, 52, 97, 94, 99, 12, 0]);
});

test('buildRecords adds no detail keys without detail; an old session has null sleep detail', () => {
  const d = buildRecords(sampleDashboard)['2026-06-22'];
  for (const key of ['hrvDeepRmssd', 'hrvEntropy', 'nonRemHr', 'spo2Low', 'spo2High', 'extra']) assert.ok(!(key in d), key);
  assert.equal(d.sleepToSleepMin, null);
  assert.equal(d.sleepAfterWakeMin, null);
});

test('runSync: the new types are stored, and a refused one leaves the others', async () => {
  const stored = {
    hrvSamples: [{ ts: '2026-06-22T03:00:00Z', rmssd: 40, sdnn: 55 }],
    respiratorySleep: [{ date: '2026-06-21', respSleep: { full: 14, deep: null, light: null, rem: null } }],
    hrZones: [{ date: '2026-06-21', hrZones: { peak: { min: 160, max: 190 } } }],
    zoneTime: [{ date: '2026-06-21', zoneMin: { light: 30, moderate: null, vigorous: null, peak: null } }],
  };
  const fields = { respiratorySleep: 'respSleep', hrZones: 'hrZones', zoneTime: 'zoneMin' };
  for (const refused of [null, ...Object.keys(stored)]) {
    const s = freshStore();
    s.setSyncState({ lastSyncedDate: '2026-06-22' });
    const x = extraHealth({ results: stored, fail: refused ? { [refused]: refusal(403) } : {} });
    const r = await sync(s, x.health);
    assert.deepEqual(r.failed, refused ? [refused] : []);
    assert.equal(s.getHrvSamples('2026-06-22T00:00:00Z', '2026-06-23T00:00:00Z').length, refused === 'hrvSamples' ? 0 : 1);
    for (const [name, field] of Object.entries(fields)) {
      assert.deepEqual(s.getDailyMetric('2026-06-21')?.[field], name === refused ? undefined : stored[name][0][field], `${name}, ${refused} refused`);
    }
    for (const name of Object.keys(fields)) assert.deepEqual(x.argsOf(name), [['2026-06-20', '2026-06-23']]);
  }
});
