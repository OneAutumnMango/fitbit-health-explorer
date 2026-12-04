const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DataStore } = require('../../src/store/db');
const { backfillStep, backfillProgress, backfillTarget } = require('../../src/sync/backfill');
const { runSync } = require('../../src/sync/sync');

const NOW = new Date('2026-06-22T12:00:00Z');
const freshStore = () => new DataStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-bf-')) }).init();
const refusal = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

// A fake Google client. `fail[name]` is a status (or 'network') for that type.
function fakeHealth(fail = {}) {
  const calls = [];
  const check = (name) => {
    if (!(name in fail)) return;
    throw fail[name] === 'network' ? new Error('socket hang up') : refusal(fail[name]);
  };
  const metric = (name, value) => (name in fail
    ? { error: 'refused', status: fail[name] === 'network' ? undefined : fail[name] }
    : value);
  const fetcher = (name, result) => async (...args) => { calls.push([name, ...args]); check(name); return result(...args); };
  const health = {
    calls,
    fail,
    getDashboard: async ({ start, end }) => {
      calls.push(['dashboard', start, end]);
      return {
        profile: { age: 34 },
        recovery: {
          restingHeartRate: metric('restingHeartRate', { series: [{ date: start, value: 60 }] }),
          hrv: metric('hrv', { series: [] }),
        },
        activity: { steps: metric('stepsDaily', { series: [] }) },
        sleep: metric('sleep', {
          sessions: [{ start: `${start}T00:00:00Z`, end: `${start}T07:00:00Z`, durationMin: 420, asleepMin: 400, stages: {}, main: true }],
        }),
        exercise: { workouts: [] },
      };
    },
    createFetchers: () => ({
      totals: fetcher('totals', (from) => [{ date: from, distanceM: 5 }]),
      skinTemperature: fetcher('skinTemperature', () => []),
      workouts: fetcher('workouts', (from) => [{ id: `w-${from}`, start: `${from}T10:00:00Z` }]),
      body: fetcher('body', () => []),
      ecg: fetcher('ecg', () => []),
      vo2Max: fetcher('vo2Max', (from) => [{ date: from, vo2MaxDevice: 42 }]),
      bodyFat: fetcher('bodyFat', (from) => [{ date: from, bodyFatPct: 18 }]),
      heartRate: fetcher('heartRate', (from) => [{ minute: `${from.slice(0, 16)}Z`, avg: 60, min: 60, max: 60, n: 1 }]),
      steps: fetcher('steps', () => []),
      spo2: fetcher('spo2', () => []),
      hrvSamples: fetcher('hrvSamples', (from) => [{ ts: from, rmssd: 40, sdnn: 50 }]),
      respiratorySleep: fetcher('respiratorySleep', (from) => [{ date: from, respSleep: { full: 14 } }]),
      hrZones: fetcher('hrZones', (from) => [{ date: from, hrZones: { peak: { min: 160, max: 190 } } }]),
      zoneTime: fetcher('zoneTime', (from) => [{ date: from, zoneMin: { peak: 3 } }]),
    }),
  };
  return health;
}

const step = (store, health, extra = {}) => backfillStep({
  store, health, accessToken: 't', timeZone: 'UTC', now: NOW, startDate: '2026-04-01', ...extra,
});
const cursors = (store) => store.getSyncState().backfill;
async function drain(store, health, extra) {
  let n = 0;
  while ((await step(store, health, extra)).remaining) assert.ok(++n < 1000, 'no end');
}

test('target: startDate, else memberSince, else 90 days', () => {
  const s = freshStore();
  assert.equal(backfillTarget(s, { today: '2026-06-22' }), '2026-03-25');
  s.setSetting('profile', { memberSince: '2020-01-05' });
  assert.equal(backfillTarget(s, { today: '2026-06-22' }), '2020-01-05');
  assert.equal(backfillTarget(s, { today: '2026-06-22', startDate: '2024-02-02' }), '2024-02-02');
});

test('first step is the newest 30 days of daily data', async () => {
  const s = freshStore();
  const h = fakeHealth();
  assert.deepEqual(await step(s, h), { remaining: true });
  assert.deepEqual(h.calls[0], ['dashboard', '2026-05-24', '2026-06-23']);
  assert.deepEqual(h.calls.find((c) => c[0] === 'workouts'), ['workouts', '2026-05-24', '2026-06-23']);
  assert.equal(h.calls.some((c) => c[0] === 'ecg'), false);
  assert.equal(cursors(s).daily.cursor, '2026-05-24');
  const d = s.getDailyMetric('2026-05-24');
  assert.equal(d.restingHr, 60);
  assert.equal(d.distanceM, 5);
  assert.equal(d.sleepDurationMin, 420);
  assert.ok(s.getScores('2026-05-24'));
});

test('then one local day at a time for each intraday stream, newest first', async () => {
  const s = freshStore();
  const h = fakeHealth();
  for (let i = 0; i < 5; i++) await step(s, h, { timeZone: 'Europe/London' });
  assert.deepEqual(h.calls.find((c) => c[0] === 'heartRate'), ['heartRate', '2026-06-21T23:00:00.000Z', NOW.toISOString()]);
  assert.deepEqual(['hr', 'steps', 'spo2', 'hrvSample'].map((n) => cursors(s)[n].cursor), Array(4).fill('2026-06-22'));
  assert.equal(s.getHrvSamples('2026-06-21T00:00:00Z', '2026-06-23T00:00:00Z').length, 1);
  await step(s, h, { timeZone: 'Europe/London' });
  assert.deepEqual(h.calls.at(-1), ['heartRate', '2026-06-20T23:00:00.000Z', '2026-06-21T23:00:00.000Z']);
  assert.equal(s.getHrMinutes('2026-06-20T23:00:00Z', '2026-06-21T23:00:00Z').length, 1);
});

test('runs down to the target, fetches ECG once, and a lower target resumes downward', async () => {
  const s = freshStore();
  const h = fakeHealth();
  await drain(s, h);
  for (const name of ['daily', 'hr', 'steps', 'spo2', 'hrvSample']) assert.equal(cursors(s)[name].cursor, '2026-04-01', name);
  assert.deepEqual(h.calls.filter((c) => c[0] === 'ecg'), [['ecg', '2026-04-01']]);
  assert.deepEqual(backfillProgress(s, { target: '2026-04-01', today: '2026-06-22' }),
    { done: true, oldest: '2026-04-01', target: '2026-04-01' });
  const before = h.calls.length;
  assert.deepEqual(await step(s, h), { remaining: false, idle: true });
  assert.equal(h.calls.length, before);

  assert.equal(backfillProgress(s, { target: '2026-03-30', today: '2026-06-22' }).done, false);
  await drain(s, h, { startDate: '2026-03-30' });
  assert.deepEqual(h.calls[before], ['dashboard', '2026-03-30', '2026-04-01']);
  assert.equal(cursors(s).spo2.cursor, '2026-03-30');
});

test('progress before anything is done', () => {
  assert.deepEqual(backfillProgress(freshStore(), { target: '2026-04-01', today: '2026-06-22' }),
    { done: false, oldest: null, target: '2026-04-01' });
});

test('a transient error throws and leaves the cursor; a restart resumes', async () => {
  for (const fail of [{ hrv: 500 }, { sleep: 'network' }, { totals: 429 }, { workouts: 'network' }]) {
    const s = freshStore();
    await assert.rejects(step(s, fakeHealth(fail)), JSON.stringify(fail));
    assert.equal(cursors(s)?.daily?.cursor, undefined);
    const h = fakeHealth();
    await step(s, h, { now: new Date('2026-06-22T19:00:00Z') });
    assert.deepEqual(h.calls[0], ['dashboard', '2026-05-24', '2026-06-23']);
  }
  const s = freshStore();
  const h = fakeHealth();
  await step(s, h);
  h.fail.heartRate = 503;
  await assert.rejects(step(s, h), /503/);
  assert.equal(cursors(s).hr.cursor, undefined);
});

test('a refused optional type is skipped', async () => {
  const s = freshStore();
  await step(s, fakeHealth({ hrv: 403, totals: 404, workouts: 400 }));
  assert.equal(cursors(s).daily.cursor, '2026-05-24');
  assert.equal(cursors(s).daily.refused, undefined);
});

test('a refused stream is marked and tried again on a later day only', async () => {
  const s = freshStore();
  const h = fakeHealth({ spo2: 403 });
  await drain(s, h);
  assert.equal(h.calls.filter((c) => c[0] === 'spo2').length, 1);
  assert.equal(cursors(s).spo2.refused, '2026-06-22');
  assert.equal(cursors(s).hr.cursor, '2026-04-01');
  assert.equal(backfillProgress(s, { target: '2026-04-01', today: '2026-06-22' }).done, false);
  assert.equal(backfillProgress(s, { target: '2026-04-01', today: '2026-06-22' }).oldest, '2026-04-01');

  delete h.fail.spo2;
  await drain(s, h, { now: new Date('2026-06-23T12:00:00Z') });
  assert.equal(cursors(s).spo2.cursor, '2026-04-01');
  assert.equal(cursors(s).spo2.refused, undefined);
});

test('the daily stream is refused only when every type in it is', async () => {
  const s = freshStore();
  const all = Object.fromEntries(['restingHeartRate', 'hrv', 'stepsDaily', 'sleep', 'totals', 'skinTemperature', 'workouts', 'body', 'vo2Max', 'bodyFat', 'respiratorySleep', 'hrZones', 'zoneTime'].map((n) => [n, 403]));
  await step(s, fakeHealth(all));
  assert.deepEqual(cursors(s).daily, { cursor: '2026-06-23', refused: '2026-06-22' });
});

test('rescores only the days a chunk can affect', async () => {
  const s = freshStore();
  // The chunk ends 2026-06-22, so it can affect scores up to 66 days later.
  for (const date of ['2026-04-20', '2026-06-01', '2026-08-30']) s.upsertDailyMetric(date, { steps: 100 });
  await step(s, fakeHealth());
  assert.equal(s.getScores('2026-04-20'), null);
  assert.ok(s.getScores('2026-06-01'));
  assert.equal(s.getScores('2026-08-30'), null);
});

test('a backfilled day of heart rate is rescored', async () => {
  const s = freshStore();
  const h = fakeHealth();
  await step(s, h); // daily
  const before = s.getScores('2026-06-22');
  const rows = [{ minute: '2026-06-22T10:00Z', avg: 100, min: 100, max: 100, n: 1 }];
  const fetchers = h.createFetchers;
  h.createFetchers = (token) => ({ ...fetchers(token), heartRate: async () => rows });
  await step(s, h); // hr
  assert.equal(before?.detail.load.minutes ?? 0, 0);
  assert.equal(s.getScores('2026-06-22').detail.load.minutes, 1);
});

const at = (hours) => ({ now: new Date(NOW.getTime() + hours * 3600000) });

test('a stream that keeps failing lets the others go first and skips nothing', async () => {
  const s = freshStore();
  const h = fakeHealth({ heartRate: 500 });
  await step(s, h); // daily
  await assert.rejects(step(s, h), /500/); // hr
  assert.equal(cursors(s).hr.cursor, undefined);
  // The next run: everything else proceeds, without touching hr.
  const before = h.calls.filter((c) => c[0] === 'heartRate').length;
  for (let i = 0; i < 90; i++) await step(s, h, at(1));
  assert.equal(h.calls.filter((c) => c[0] === 'heartRate').length, before);
  assert.ok(cursors(s).steps.cursor < '2026-06-01');
  assert.ok(cursors(s).spo2.cursor < '2026-06-01');
  assert.ok(cursors(s).hrvSample.cursor < '2026-06-01');
});

test('a failed stream is retried after a few hours, from the same day', async () => {
  const s = freshStore();
  const h = fakeHealth();
  await step(s, h);
  h.fail.heartRate = 500;
  await assert.rejects(step(s, h), /500/);
  delete h.fail.heartRate;
  await step(s, h, at(7));
  assert.deepEqual(h.calls.at(-1).slice(0, 2), ['heartRate', '2026-06-22T00:00:00.000Z']);
  assert.deepEqual(cursors(s).hr, { cursor: '2026-06-22' });
});

test('failed streams are retried once nothing else is left, the longest waiting first', async () => {
  const s = freshStore();
  const h = fakeHealth({ heartRate: 500, spo2: 500 });
  let errors = 0;
  // Each failure ends a run; a minute passes between runs.
  const run = async (minute) => {
    try {
      while ((await step(s, h, at(minute / 60))).remaining);
    } catch { errors++; }
  };
  await run(0); // hr fails
  await run(1); // spo2 fails
  await run(2); // the rest completes, then hr is tried once
  assert.equal(errors, 3);
  assert.equal(cursors(s).daily.cursor, '2026-04-01');
  assert.equal(cursors(s).steps.cursor, '2026-04-01');
  const last = () => h.calls.at(-1)[0];
  assert.equal(last(), 'heartRate');
  await run(3);
  assert.equal(last(), 'spo2');
});

const progress = (s) => backfillProgress(s, { target: '2026-04-01', today: '2026-06-22' });
const nextDay = { now: new Date('2026-06-23T12:00:00Z') };
const count = (h, name) => h.calls.filter((c) => c[0] === name).length;

test('a refused optional type is remembered and retried on a later day only', async () => {
  const s = freshStore();
  const h = fakeHealth({ workouts: 403, hrv: 403 });
  await drain(s, h);
  assert.deepEqual(cursors(s).missed.workouts, { from: '2026-04-01', to: '2026-06-23', tried: '2026-06-22' });
  assert.deepEqual(cursors(s).missed.hrv, { from: '2026-04-01', to: '2026-06-23', tried: '2026-06-22' });
  assert.equal(progress(s).done, true);
  assert.deepEqual(progress(s).refused.sort(), ['hrv', 'workouts']);
  const before = h.calls.length;
  assert.deepEqual(await step(s, h), { remaining: false, idle: true });
  assert.equal(h.calls.length, before);

  delete h.fail.workouts;
  delete h.fail.hrv;
  h.calls.length = 0;
  await drain(s, h, nextDay);
  // The missed range, newest first, a chunk at a time.
  assert.deepEqual(h.calls.filter((c) => c[0] === 'workouts'), [
    ['workouts', '2026-05-24', '2026-06-23'], ['workouts', '2026-04-24', '2026-05-24'],
    ['workouts', '2026-04-01', '2026-04-24'],
  ]);
  assert.equal(count(h, 'dashboard'), 3);
  assert.equal(s.countWorkouts(), 3);
  assert.deepEqual(cursors(s).missed, {});
  assert.equal(progress(s).refused, undefined);
});

test('a retry that is refused again waits for another day', async () => {
  const s = freshStore();
  const h = fakeHealth({ body: 404 });
  await drain(s, h);
  h.calls.length = 0;
  await drain(s, h, nextDay);
  assert.equal(h.calls.length, 3); // each chunk of the range, once
  assert.equal(cursors(s).missed.body.from, '2026-04-01');
  assert.equal(cursors(s).missed.body.tried, '2026-06-23');
  assert.deepEqual(progress(s).refused, ['body']);
});

test('a refused ECG request, made only for the last chunk, is retried from the target', async () => {
  const s = freshStore();
  const h = fakeHealth({ ecg: 403 });
  await drain(s, h);
  assert.deepEqual(progress(s).refused, ['ecg']);
  delete h.fail.ecg;
  h.calls.length = 0;
  await drain(s, h, nextDay);
  assert.deepEqual(h.calls, [['ecg', '2026-04-01']]);
  assert.equal(progress(s).refused, undefined);
});

test('a transient error during a retry keeps the range', async () => {
  const s = freshStore();
  const h = fakeHealth({ workouts: 403 });
  await drain(s, h);
  h.fail.workouts = 500;
  await assert.rejects(step(s, h, nextDay), /500/);
  assert.equal(cursors(s).missed.workouts.to, '2026-06-23');
  // Not again straight away.
  assert.deepEqual(await step(s, h, nextDay), { remaining: false, idle: true });
});

test('totals that are only partly refused are retried too', async () => {
  const s = freshStore();
  const h = fakeHealth();
  const fetchers = h.createFetchers;
  h.createFetchers = (token) => ({
    ...fetchers(token),
    totals: async (from) => Object.assign([{ date: from, distanceM: 5 }], { refused: ['sedentary-period'] }),
  });
  await step(s, h);
  assert.deepEqual(progress(s).refused, ['totals']);
});

test('a refused stream is named in the progress', async () => {
  const s = freshStore();
  await drain(s, fakeHealth({ spo2: 403 }));
  assert.deepEqual(progress(s).refused, ['spo2']);
});

test('a gap left by time offline is fetched, and counts until it is', async () => {
  const s = freshStore();
  const health = fakeHealth();
  await drain(s, health);
  s.setSyncState({ gap: { from: '2026-01-01', to: '2026-03-01' } });
  assert.equal(backfillProgress(s, { target: '2026-01-01', today: '2026-06-22' }).done, false);
  health.calls.length = 0;
  await drain(s, health, { startDate: '2026-01-01' });
  const spans = health.calls.filter((c) => c[0] === 'dashboard').map((c) => c.slice(1));
  assert.deepEqual(spans.slice(0, 2), [['2026-01-30', '2026-03-01'], ['2026-01-01', '2026-01-30']]);
  assert.equal(s.getSyncState().gap, null);
  assert.ok(s.getDailyMetric('2026-01-30'));
});

test('a permanently refused chunk does not hide the older missed ones', async () => {
  const s = freshStore();
  const health = fakeHealth();
  const asked = [];
  health.createFetchers = ((make) => () => ({
    ...make(),
    workouts: async (from, to) => { asked.push([from, to]); if (to > '2026-06-01') throw refusal(403); return []; },
  }))(health.createFetchers);
  s.setSyncState({
    backfill: {
      daily: { cursor: '2026-04-01' }, hr: { cursor: '2026-04-01' }, steps: { cursor: '2026-04-01' }, spo2: { cursor: '2026-04-01' },
      missed: { workouts: { from: '2026-04-01', to: '2026-06-23', tried: '2026-06-21' } },
    },
  });
  await drain(s, health);
  assert.deepEqual(asked.map(([from]) => from), ['2026-05-24', '2026-04-24', '2026-04-01']);
  assert.deepEqual(s.getSyncState().backfill.missed.workouts, { from: '2026-05-24', to: '2026-06-23', tried: '2026-06-22' });
});

test('a daily chunk also rescores the day before it', async () => {
  const s = freshStore();
  s.upsertDailyMetric('2026-05-23', { steps: 1 });
  s.saveScores('2026-05-23', { recovery: 1 });
  await step(s, fakeHealth()); // the chunk from 2026-05-24
  assert.equal(cursors(s).daily.cursor, '2026-05-24');
  assert.equal(s.getScores('2026-05-23').recovery, null);
});

test('a daily chunk fetches and stores VO2 max and body fat', async () => {
  const s = freshStore();
  const h = fakeHealth();
  await step(s, h);
  for (const name of ['vo2Max', 'bodyFat']) {
    assert.deepEqual(h.calls.filter((c) => c[0] === name), [[name, '2026-05-24', '2026-06-23']]);
  }
  const day = s.getDailyMetric('2026-05-24');
  assert.equal(day.vo2MaxDevice, 42);
  assert.equal(day.bodyFatPct, 18);
  assert.equal(day.distanceM, 5);
});

test('refused VO2 max and body fat are skipped, remembered and retried', async () => {
  for (const name of ['vo2Max', 'bodyFat']) {
    for (const status of [400, 403, 404]) {
      const s = freshStore();
      const h = fakeHealth({ [name]: status });
      await step(s, h);
      assert.equal(cursors(s).daily.cursor, '2026-05-24', `${name} ${status}`);
      assert.deepEqual(progress(s).refused, [name]);
      delete h.fail[name];
      await drain(s, h, nextDay);
      assert.equal(progress(s).refused, undefined);
      const field = name === 'vo2Max' ? 'vo2MaxDevice' : 'bodyFatPct';
      assert.ok(s.getDailyMetric('2026-05-24')[field]);
    }
  }
});

test('a transient error from VO2 max or body fat leaves the cursor', async () => {
  for (const name of ['vo2Max', 'bodyFat']) {
    for (const status of [429, 500, 'network']) {
      const s = freshStore();
      await assert.rejects(step(s, fakeHealth({ [name]: status })), `${name} ${status}`);
      assert.equal(cursors(s).daily.cursor, undefined);
      assert.deepEqual(cursors(s).missed, undefined);
    }
  }
});

// ---- the one-time refetch of history fetched before the new fields ----

// A store as an earlier version left it: history fetched, no `fieldsVersion`.
function upgraded(backfill = { daily: { cursor: '2026-05-01' } }) {
  const s = freshStore();
  s.setSyncState({ backfill });
  return s;
}
// All streams already at the target, so the next steps are the retries.
const complete = (extra) => ({
  ...Object.fromEntries(['daily', 'hr', 'steps', 'spo2', 'hrvSample'].map((n) => [n, { cursor: '2026-04-01' }])),
  ...extra,
});
const REFETCHED = ['bodyFat', 'hrZones', 'hrv', 'respiratorySleep', 'vo2Max', 'zoneTime'];
const NEWEST = ['hrZones', 'respiratorySleep', 'zoneTime'];
const queued = (from) => ({ from, to: '2026-06-23', refetch: true });
const missedNames = (s) => Object.keys(cursors(s).missed).sort();

test('an upgraded install refetches fetched history once, not reported as refused', async () => {
  const s = upgraded();
  const health = fakeHealth();
  await step(s, health);
  assert.equal(s.getSyncState().fieldsVersion, 2);
  assert.deepEqual(missedNames(s), REFETCHED);
  assert.equal(cursors(s).missed.hrv.from, '2026-05-01');
  for (const name of REFETCHED) assert.equal(cursors(s).missed[name].refetch, true, name);
  assert.equal(progress(s).refused, undefined);
  await drain(s, health);
  assert.deepEqual(cursors(s).missed, {});
});

test('the refetch runs after the normal history fetch and stores the new fields', async () => {
  const s = upgraded(complete());
  const h = fakeHealth();
  await drain(s, h);
  const spans = [['2026-05-24', '2026-06-23'], ['2026-04-24', '2026-05-24'], ['2026-04-01', '2026-04-24']];
  for (const name of ['dashboard', 'vo2Max', 'bodyFat', 'respiratorySleep', 'hrZones', 'zoneTime']) {
    assert.deepEqual(h.calls.filter((c) => c[0] === name).map((c) => c.slice(1)), spans, name);
  }
  assert.equal(h.calls.length, 18);
  assert.equal(s.getDailyMetric('2026-05-24').vo2MaxDevice, 42);
  assert.equal(s.getDailyMetric('2026-05-24').bodyFatPct, 18);
  const stored = s.getDailyMetric('2026-05-24');
  assert.deepEqual(stored.respSleep, { full: 14 });
  assert.deepEqual(stored.hrZones, { peak: { min: 160, max: 190 } });
  assert.deepEqual(stored.zoneMin, { peak: 3 });

  const fresh = upgraded(complete({ daily: { cursor: '2026-05-01' } }));
  const other = fakeHealth();
  await step(fresh, other); // the daily chunk below the cursor comes first
  assert.deepEqual(other.calls[0], ['dashboard', '2026-04-01', '2026-05-01']);
  assert.deepEqual(cursors(fresh).missed.vo2Max, queued('2026-05-01'));
});

test('an install with no fetched daily history queues nothing', async () => {
  for (const backfill of [
    undefined,
    { hr: { cursor: '2026-05-01' } },
    { daily: { failed: '2026-06-01T00:00:00Z' } },
    { daily: { cursor: '2026-06-23', refused: '2026-06-21' } },
  ]) {
    const s = freshStore();
    if (backfill) s.setSyncState({ backfill });
    await step(s, fakeHealth());
    assert.equal(s.getSyncState().fieldsVersion, 2);
    assert.equal(cursors(s).missed, undefined, JSON.stringify(backfill));
    // Nor later, once there is a daily cursor.
    await step(s, fakeHealth());
    assert.equal(cursors(s).missed, undefined);
  }
});

test('a cursor of today is refetched', async () => {
  // hr has not started, so it goes first and the queue is left as it was made.
  const s = upgraded(complete({ daily: { cursor: '2026-06-22' }, hr: undefined }));
  const h = fakeHealth();
  await step(s, h, { startDate: '2026-06-22' });
  assert.deepEqual(h.calls.map((c) => c[0]), ['heartRate']);
  assert.deepEqual(cursors(s).missed, Object.fromEntries(REFETCHED.map((n) => [n, queued('2026-06-22')])));
});

test('the refetch is queued even if the first step fails, and only once', async () => {
  const s = upgraded(complete({ daily: { cursor: '2026-05-01' } }));
  await assert.rejects(step(s, fakeHealth({ totals: 500 })), /500/);
  assert.equal(s.getSyncState().fieldsVersion, 2);
  assert.deepEqual(missedNames(s), REFETCHED);

  const h = fakeHealth();
  await drain(s, h, at(7));
  assert.deepEqual(cursors(s).missed, {});
  h.calls.length = 0;
  assert.deepEqual(await step(s, h, at(8)), { remaining: false, idle: true });
  await drain(s, h, nextDay);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(cursors(s).missed, {});
});

test('a refetch half done survives a restart and goes on from there', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-bf-'));
  let s = new DataStore({ dir }).init();
  s.setSyncState({ backfill: complete() });
  const first = fakeHealth();
  await step(s, first); // one chunk of one type
  const name = REFETCHED.find((n) => cursors(s).missed[n].at);
  assert.deepEqual(cursors(s).missed[name], { ...queued('2026-04-01'), at: '2026-05-24' });
  assert.equal(progress(s).refused, undefined);
  s.db.close();

  s = new DataStore({ dir }).init();
  const h = fakeHealth();
  await drain(s, h);
  assert.equal(first.calls.length + h.calls.length, 18); // nothing asked twice
  assert.deepEqual(cursors(s).missed, {});
});

test('a transient failure during the refetch keeps its place and stays unreported', async () => {
  for (const [name, failing] of [['vo2Max', 'vo2Max'], ['bodyFat', 'bodyFat'], ['hrv', 'sleep']]) {
    for (const status of [429, 500, 'network']) {
      const s = upgraded(complete({ missed: { [name]: { ...queued('2026-04-01'), at: '2026-05-24' } } }));
      s.setSyncState({ fieldsVersion: 2 });
      const h = fakeHealth({ [failing]: status });
      await assert.rejects(step(s, h), `${name} ${status}`);
      assert.deepEqual(cursors(s).missed[name],
        { ...queued('2026-04-01'), at: '2026-05-24', failed: NOW.toISOString() });
      assert.equal(progress(s).refused, undefined);

      delete h.fail[failing];
      h.calls.length = 0;
      await drain(s, h, at(7));
      assert.deepEqual(h.calls[0].slice(1), ['2026-04-24', '2026-05-24']);
      assert.deepEqual(cursors(s).missed, {});
    }
  }
});

test('a refetch type refused for its whole pass is then reported and retried', async () => {
  for (const name of REFETCHED) {
    const s = upgraded(complete());
    const h = fakeHealth({ [name]: 403 });
    await drain(s, h);
    assert.deepEqual(cursors(s).missed, { [name]: { from: '2026-04-01', to: '2026-06-23', tried: '2026-06-22' } });
    assert.deepEqual(progress(s).refused, [name]);
    delete h.fail[name];
    await drain(s, h, nextDay);
    assert.deepEqual(cursors(s).missed, {});
  }
});

test('the refetch takes in a range already missed, and restarts its pass', async () => {
  const s = upgraded(complete({
    daily: { cursor: '2026-05-01' },
    missed: {
      // Older than the cursor, half way through a pass.
      hrv: { from: '2026-03-01', to: '2026-04-15', at: '2026-04-01', left: { from: '2026-04-01', to: '2026-04-15' }, failed: '2026-06-22T11:00:00Z' },
      vo2Max: { from: '2026-05-10', to: '2026-05-20', tried: '2026-06-22' },
      workouts: { from: '2026-04-01', to: '2026-05-01', tried: '2026-06-22' },
    },
  }));
  await step(s, fakeHealth(), { startDate: '2026-05-01' });
  const { missed } = cursors(s);
  // Whichever was worked on first, the others are as queued.
  assert.equal(missed.hrv.from, '2026-03-01');
  assert.equal(missed.hrv.to, '2026-06-23');
  assert.equal(missed.hrv.left, undefined);
  assert.equal(missed.hrv.failed, undefined);
  assert.deepEqual(missed.bodyFat && { from: missed.bodyFat.from, to: missed.bodyFat.to }, { from: '2026-05-01', to: '2026-06-23' });
  assert.deepEqual(missed.workouts, { from: '2026-04-01', to: '2026-05-01', tried: '2026-06-22' });
  // vo2Max was tried today, but its new range was not.
  assert.equal(missed.vo2Max.tried, undefined);
  assert.equal(missed.vo2Max.from, '2026-05-01');
  assert.deepEqual(progress(s).refused, ['workouts']);
});

test('a pending gap is fetched before the refetch, and neither is lost', async () => {
  const s = upgraded(complete());
  s.setSyncState({ gap: { from: '2026-05-01', to: '2026-05-10' } });
  const h = fakeHealth();
  await step(s, h);
  assert.deepEqual(h.calls[0], ['dashboard', '2026-05-01', '2026-05-10']);
  assert.equal(s.getSyncState().gap, null);
  assert.deepEqual(missedNames(s), REFETCHED);
  assert.deepEqual(cursors(s).missed.hrv, queued('2026-04-01'));
  await drain(s, h);
  assert.deepEqual(cursors(s).missed, {});
});

test('a gap refused during a refetch reports the type and asks for all of it again', async () => {
  const s = upgraded(complete({ missed: { vo2Max: { ...queued('2026-04-01'), at: '2026-05-24' } } }));
  s.setSyncState({ fieldsVersion: 2, gap: { from: '2026-05-01', to: '2026-05-10' } });
  await step(s, fakeHealth({ vo2Max: 403 }));
  assert.deepEqual(cursors(s).missed.vo2Max, { from: '2026-04-01', to: '2026-06-23', tried: '2026-06-22' });
  assert.deepEqual(progress(s).refused, ['vo2Max']);
});

test('another Google account drops the refetch and none is queued for it', async () => {
  for (const before of [{}, { fieldsVersion: 2 }]) {
    const s = upgraded(complete());
    s.setSyncState({ account: 'one', ...before });
    if (before.fieldsVersion) s.setSyncState({ backfill: complete({ missed: { hrv: queued('2026-04-01') } }) });
    else await step(s, fakeHealth());
    const health = {
      getTimeZone: async () => 'UTC',
      getAccountId: async () => 'two',
      getDashboard: async () => ({ profile: { age: 34 }, recovery: {}, activity: {} }),
    };
    await runSync({ store: s, accessToken: 't', health, now: NOW });
    await step(s, fakeHealth());
    assert.equal(s.getSyncState().fieldsVersion, 2);
    assert.equal(cursors(s).missed, undefined);
    assert.equal(cursors(s).daily.cursor, '2026-05-24');
  }
});

// A client whose dashboard refuses the metrics listed in `refusing`.
function refusingHealth(...names) {
  const health = fakeHealth();
  health.refusing = new Set(names);
  const get = health.getDashboard;
  health.getDashboard = async (args) => {
    const dash = await get(args);
    const error = { error: 'refused', status: 403 };
    if (health.refusing.has('spo2')) dash.recovery.spo2 = error;
    if (health.refusing.has('sleep')) dash.sleep = error;
    return dash;
  };
  return health;
}
const wholeRange = { from: '2026-04-01', to: '2026-06-23', tried: '2026-06-22' };

test('sleep or SpO2 refused while hrv is retried is remembered, reported and retried', async () => {
  for (const names of [['sleep'], ['spo2'], ['sleep', 'spo2']]) {
    // The one-time refetch, and an ordinary retry of a refused hrv.
    for (const hrv of [undefined, { from: '2026-04-01', to: '2026-06-23', tried: '2026-06-21' }]) {
      const s = upgraded(complete(hrv && { missed: { hrv } }));
      if (hrv) s.setSyncState({ fieldsVersion: 2 });
      const h = refusingHealth(...names);
      await drain(s, h); // ends although the refusal persists
      assert.deepEqual(cursors(s).missed, Object.fromEntries(names.map((n) => [n, wholeRange])));
      assert.deepEqual(progress(s).refused.sort(), names);

      await drain(s, h, nextDay); // still refused: ends again
      assert.deepEqual(progress(s).refused.sort(), names);

      h.refusing.clear();
      await drain(s, h, { now: new Date('2026-06-24T12:00:00Z') });
      assert.deepEqual(cursors(s).missed, {});
      assert.equal(progress(s).refused, undefined);
    }
  }
});

test('a sleep or SpO2 pass that covers the chunk is not reset by the hrv retry', async () => {
  const pass = {
    from: '2026-04-01', to: '2026-06-23', at: '2026-05-24',
    left: { from: '2026-05-24', to: '2026-06-23' }, tried: '2026-06-22',
  };
  const s = upgraded(complete({ missed: { sleep: pass, spo2: pass, hrv: queued('2026-04-01') } }));
  s.setSyncState({ fieldsVersion: 2 });
  await drain(s, refusingHealth('sleep', 'spo2'));
  assert.deepEqual(cursors(s).missed, { sleep: pass, spo2: pass });
});

test('a sleep range that does not cover the hrv chunk is widened to hold it', async () => {
  const s = upgraded(complete({
    missed: { sleep: { from: '2026-03-01', to: '2026-04-15', tried: '2026-06-22' }, hrv: queued('2026-04-01') },
  }));
  s.setSyncState({ fieldsVersion: 2 });
  await step(s, refusingHealth('sleep'));
  assert.deepEqual(cursors(s).missed.sleep, { from: '2026-03-01', to: '2026-06-23', tried: '2026-06-22' });
});

test('a new refetch queues only the types of the versions above the stored one', async () => {
  for (const [stored, names] of [[undefined, REFETCHED], [1, NEWEST], [2, undefined]]) {
    const s = upgraded(complete());
    if (stored) s.setSyncState({ fieldsVersion: stored });
    const h = fakeHealth();
    await step(s, h);
    assert.equal(s.getSyncState().fieldsVersion, 2);
    assert.deepEqual(cursors(s).missed && missedNames(s), names, `version ${stored}`);
  }
});
