const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DatabaseSync } = require('node:sqlite');
const { DataStore } = require('../../src/store/db');
const parsers = require('../../src/google/parsers');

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
  s.saveScores('2026-06-22', { recovery: 72, load: 8.4 });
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

const hr = (minute, avg = 60) => ({ minute, avg, min: avg - 1, max: avg + 1, n: 3 });

test('intraday upserts never duplicate and return parser row shapes', () => {
  const s = freshStore();
  for (const avg of [60, 70]) {
    s.upsertHrMinutes([hr('2026-06-22T10:00Z', avg)]);
    s.upsertStepMinutes([{ minute: '2026-06-22T10:00Z', steps: avg }]);
    s.upsertSpo2([{ ts: '2026-06-22T10:00:00Z', value: avg }]);
  }
  const all = ['2026-06-22T00:00:00Z', '2026-06-23T00:00:00Z'];
  assert.deepEqual(s.getHrMinutes(...all), [hr('2026-06-22T10:00Z', 70)]);
  assert.deepEqual(s.getStepMinutes(...all), [{ minute: '2026-06-22T10:00Z', steps: 70 }]);
  assert.deepEqual(s.getSpo2(...all), [{ ts: '2026-06-22T10:00:00Z', value: 70 }]);
});

test('intraday ranges are half-open for any instant format', () => {
  const s = freshStore();
  const times = ['09:59', '10:00', '10:01'];
  s.upsertHrMinutes(times.map((t) => hr(`2026-06-22T${t}Z`)));
  s.upsertStepMinutes(times.map((t) => ({ minute: `2026-06-22T${t}Z`, steps: 1 })));
  s.upsertSpo2(times.map((t) => ({ ts: `2026-06-22T${t}:00Z`, value: 97 })));
  for (const suffix of ['Z', ':00Z', ':00.000Z']) {
    const range = [`2026-06-22T10:00${suffix}`, `2026-06-22T10:01${suffix}`];
    assert.deepEqual(s.getHrMinutes(...range).map((r) => r.minute), ['2026-06-22T10:00Z']);
    assert.deepEqual(s.getStepMinutes(...range).map((r) => r.minute), ['2026-06-22T10:00Z']);
    assert.deepEqual(s.getSpo2(...range).map((r) => r.ts), ['2026-06-22T10:00:00Z']);
  }
  // A bound part-way through a minute excludes the earlier instant.
  assert.deepEqual(s.getHrMinutes('2026-06-22T10:00:30Z', '2026-06-22T10:01:30Z').map((r) => r.minute), ['2026-06-22T10:01Z']);
});

test('newestSample per kind', () => {
  const s = freshStore();
  for (const kind of ['hr', 'steps', 'spo2']) assert.equal(s.newestSample(kind), null);
  s.upsertHrMinutes([hr('2026-06-22T10:01Z'), hr('2026-06-22T10:00Z')]);
  s.upsertStepMinutes([{ minute: '2026-06-22T11:00Z', steps: 1 }]);
  s.upsertSpo2([{ ts: '2026-06-22T12:00:00Z', value: 97 }]);
  assert.equal(s.newestSample('hr'), '2026-06-22T10:01Z');
  assert.equal(s.newestSample('steps'), '2026-06-22T11:00Z');
  assert.equal(s.newestSample('spo2'), '2026-06-22T12:00:00Z');
});

test('HRV samples upsert by time, count as data, page and reset', () => {
  const s = freshStore();
  const ts = '2026-06-22T10:00:00Z';
  const all = ['2026-06-22T00:00:00Z', '2026-06-23T00:00:00Z'];
  assert.equal(s.hasData(), false);
  s.upsertHrvSamples([{ ts, rmssd: 40, sdnn: 50 }]);
  s.upsertHrvSamples([{ ts, rmssd: 45, sdnn: null }]);
  assert.deepEqual(s.getHrvSamples(...all), [{ ts, rmssd: 45, sdnn: null }]);
  assert.equal(s.hasData(), true);
  assert.equal(s.newestSample('hrvSample'), ts);
  assert.equal(s.oldestSample('hrvSample'), ts);
  // Bounds are compared at second precision.
  const page = (from) => s.getSamplePage('hrvSample', { from, to: all[1], limit: 5 });
  assert.deepEqual(page(ts), [{ ts, rmssd: 45, sdnn: null }]);
  assert.deepEqual(page('2026-06-22T10:00:01Z'), []);
  s.reset();
  assert.deepEqual(s.getHrvSamples(...all), []);
  assert.equal(s.hasData(), false);
});

test('intraday bulk upsert is atomic', () => {
  const s = freshStore();
  assert.throws(() => s.upsertStepMinutes([{ minute: '2026-06-22T10:00Z', steps: 1 }, { minute: '2026-06-22T10:01Z', steps: {} }]));
  assert.equal(s.newestSample('steps'), null);
});

test('sleep sessions are dated by local end and returned oldest first', () => {
  const s = freshStore();
  const night = parsers.sleepSession({ sleep: { interval: { startTime: '2026-06-21T10:00:00Z', endTime: '2026-06-21T18:00:00Z' }, metadata: { mainSleep: true } } });
  const nap = parsers.sleepSession({ sleep: { interval: { startTime: '2026-06-20T01:00:00Z', endTime: '2026-06-20T02:00:00Z' }, metadata: { nap: true } } });
  const open = parsers.sleepSession({ sleep: { interval: { startTime: '2026-06-21T20:00:00Z' } } });
  s.upsertSleepSessions([night, nap, open], 'Pacific/Auckland');
  s.upsertSleepSessions([night], 'Pacific/Auckland');
  const got = s.getSleepSessions('2026-06-20', '2026-06-22');
  assert.deepEqual(got.map((x) => [x.date, x.start]), [['2026-06-20', nap.start], ['2026-06-22', night.start]]);
  assert.equal(got[1].main, true);
  assert.equal(s.getSleepSessions('2026-06-22', '2026-06-22').length, 1);
  assert.deepEqual(s.db.prepare('SELECT is_main FROM sleep_sessions ORDER BY start').all().map((r) => r.is_main), [0, 1]);
});

test('workouts upsert, page newest first and count', () => {
  const s = freshStore();
  const make = (id, day) => parsers.workout({ name: id, exercise: { interval: { startTime: `2026-06-${day}T10:00:00Z` } } });
  s.upsertWorkouts([make('a', '20'), make('c', '22'), make('b', '21')]);
  s.upsertWorkouts([make('a', '20')]);
  assert.equal(s.countWorkouts(), 3);
  assert.deepEqual(s.getWorkouts().map((w) => w.id), ['c', 'b', 'a']);
  assert.deepEqual(s.getWorkouts({ limit: 1, offset: 1 }).map((w) => w.id), ['b']);
});

test('body upsert never overwrites a value with null', () => {
  const s = freshStore();
  const ts = '2026-06-22T10:00:00Z';
  s.upsertBody([{ ts, weightKg: 80, heightCm: null }, { ts, weightKg: null, heightCm: 180 }]);
  s.upsertBody([{ ts: '2026-06-01T10:00:00Z', weightKg: 81, heightCm: null }, { ts, weightKg: null, heightCm: null }]);
  assert.deepEqual(s.getBody(), [
    { ts: '2026-06-01T10:00:00Z', weightKg: 81, heightCm: null },
    { ts, weightKg: 80, heightCm: 180 },
  ]);
  assert.deepEqual(s.getBody(ts).map((r) => r.ts), [ts]);
});

test('ecg and irregular rhythm upsert, newest first', () => {
  const s = freshStore();
  const rows = [{ id: 'a', start: '2026-06-20T10:00:00Z' }, { id: 'b', start: '2026-06-21T10:00:00Z' }];
  for (let i = 0; i < 2; i++) { s.upsertEcg(rows); s.upsertIrn(rows); }
  assert.deepEqual(s.getEcg(), [rows[1], rows[0]]);
  assert.deepEqual(s.getIrn(), [rows[1], rows[0]]);
});

function fillAll(s) {
  s.upsertDailyMetric('2026-06-22', { hrv: 50 });
  s.upsertHrMinutes([hr('2026-06-22T10:00Z')]);
  s.upsertStepMinutes([{ minute: '2026-06-22T10:00Z', steps: 1 }]);
  s.upsertSpo2([{ ts: '2026-06-22T10:00:00Z', value: 97 }]);
  s.upsertSleepSessions([{ start: '2026-06-21T22:00:00Z', end: '2026-06-22T06:00:00Z', nap: false }], 'UTC');
  s.upsertWorkouts([{ id: 'w', start: '2026-06-22T10:00:00Z' }]);
  s.upsertBody([{ ts: '2026-06-22T10:00:00Z', weightKg: 80, heightCm: null }]);
  s.upsertEcg([{ id: 'e', start: '2026-06-22T10:00:00Z' }]);
  s.upsertIrn([{ id: 'i', start: '2026-06-22T10:00:00Z' }]);
  s.upsertHrvSamples([{ ts: '2026-06-22T10:00:00Z', rmssd: 40, sdnn: 50 }]);
}
const NEW_KEYS = ['intradayHr', 'intradaySteps', 'intradaySpo2', 'sleepSessions', 'workouts', 'body', 'ecg', 'irn', 'intradayHrv'];

test('exportAll includes the new tables and reset clears them', () => {
  const s = freshStore();
  fillAll(s);
  for (const key of NEW_KEYS) assert.equal(s.exportAll()[key].length, 1, key);
  s.reset();
  for (const key of NEW_KEYS) assert.equal(s.exportAll()[key].length, 0, key);
  assert.deepEqual(s.exportAll().dailyMetrics, {});
});

test('an existing database upgrades in place', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-store-'));
  const old = new DatabaseSync(path.join(dir, 'health.db'));
  old.exec(`
    CREATE TABLE daily (date TEXT PRIMARY KEY, json TEXT);
    CREATE TABLE scores (date TEXT PRIMARY KEY, json TEXT);
    CREATE TABLE settings (key TEXT PRIMARY KEY, json TEXT);
    INSERT INTO daily VALUES ('2026-06-22', '{"date":"2026-06-22","hrv":50}');
    INSERT INTO scores VALUES ('2026-06-22', '{"date":"2026-06-22","recovery":72}');
    INSERT INTO settings VALUES ('maxHeartRate', '186');
  `);
  old.close();
  const s = new DataStore({ dir }).init();
  assert.equal(s.getDailyMetric('2026-06-22').hrv, 50);
  assert.equal(s.getScores('2026-06-22').recovery, 72);
  assert.equal(s.getSetting('maxHeartRate'), 186);
  fillAll(s);
  assert.equal(s.countWorkouts(), 1);
});

test('a sleep session replaces the stored sessions it overlaps', () => {
  const s = freshStore();
  const session = (start, end) => ({ start: `2026-06-${start}Z`, end: `2026-06-${end}Z`, nap: false });
  const before = session('21T12:00:00', '21T13:00:00');
  const touching = session('22T06:00:00', '22T07:00:00');
  s.upsertSleepSessions([before, session('21T22:00:00', '22T06:00:00'), touching], 'UTC');
  const revised = session('21T22:10:00.500', '22T06:00:00');
  s.upsertSleepSessions([revised], 'UTC');
  assert.deepEqual(s.getSleepSessions().map((x) => x.start), [before.start, revised.start, touching.start]);
});

test('sessions that overlap within one fetch are all kept', () => {
  const s = freshStore();
  const rows = [
    { start: '2026-06-21T22:00:00Z', end: '2026-06-22T06:00:00Z' },
    { start: '2026-06-21T23:00:00Z', end: '2026-06-22T01:00:00Z' },
  ];
  s.upsertSleepSessions(rows, 'UTC');
  s.upsertSleepSessions(rows, 'UTC');
  assert.equal(s.getSleepSessions().length, 2);
});

test('events with the same start are listed by id', () => {
  const s = freshStore();
  const rows = ['b', 'c', 'a'].map((id) => ({ id, start: '2026-06-20T10:00:00Z' }));
  s.upsertWorkouts(rows);
  s.upsertEcg(rows);
  assert.deepEqual(s.getWorkouts().map((w) => w.id), ['c', 'b', 'a']);
  assert.deepEqual(s.getEcg().map((w) => w.id), ['c', 'b', 'a']);
  assert.deepEqual(s.getWorkouts({ limit: 1, offset: 1 }).map((w) => w.id), ['b']);
});

test('the heart-rate span is found without scanning the table', (t) => {
  const store = new DataStore({ dir: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'fitbit-span-')) }).init();
  t.after(() => store.close());
  assert.equal(store.hrSpan(), null);
  store.upsertHrMinutes(['2026-01-02T00:00', '2026-01-01T00:00'].map((m) => ({ minute: `${m}Z`, avg: 1, min: 1, max: 1, n: 1 })));
  const spy = t.mock.method(store.db, 'prepare');
  assert.deepEqual(store.hrSpan(), { first: '2026-01-01T00:00Z', last: '2026-01-02T00:00Z' });
  const sql = spy.mock.calls[0].arguments[0];
  spy.mock.restore();
  const plan = store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
  assert.equal(plan.some((d) => /SCAN intraday_hr/.test(d)), false, plan.join('; '));
});
