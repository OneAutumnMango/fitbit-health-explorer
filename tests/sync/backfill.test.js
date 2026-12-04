const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DataStore } = require('../../src/store/db');
const { backfillStep, backfillProgress, backfillTarget } = require('../../src/sync/backfill');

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
  for (let i = 0; i < 4; i++) await step(s, h, { timeZone: 'Europe/London' });
  assert.deepEqual(h.calls.find((c) => c[0] === 'heartRate'), ['heartRate', '2026-06-21T23:00:00.000Z', NOW.toISOString()]);
  assert.deepEqual([cursors(s).hr.cursor, cursors(s).steps.cursor, cursors(s).spo2.cursor], ['2026-06-22', '2026-06-22', '2026-06-22']);
  await step(s, h, { timeZone: 'Europe/London' });
  assert.deepEqual(h.calls.at(-1), ['heartRate', '2026-06-20T23:00:00.000Z', '2026-06-21T23:00:00.000Z']);
  assert.equal(s.getHrMinutes('2026-06-20T23:00:00Z', '2026-06-21T23:00:00Z').length, 1);
});

test('runs down to the target, fetches ECG once, and a lower target resumes downward', async () => {
  const s = freshStore();
  const h = fakeHealth();
  await drain(s, h);
  for (const name of ['daily', 'hr', 'steps', 'spo2']) assert.equal(cursors(s)[name].cursor, '2026-04-01', name);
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
  const all = Object.fromEntries(['restingHeartRate', 'hrv', 'stepsDaily', 'sleep', 'totals', 'skinTemperature', 'workouts', 'body', 'vo2Max', 'bodyFat'].map((n) => [n, 403]));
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
  for (let i = 0; i < 60; i++) await step(s, h, at(1));
  assert.equal(h.calls.filter((c) => c[0] === 'heartRate').length, before);
  assert.ok(cursors(s).steps.cursor < '2026-06-01');
  assert.ok(cursors(s).spo2.cursor < '2026-06-01');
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
