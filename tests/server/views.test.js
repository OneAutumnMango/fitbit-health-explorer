const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { createServer } = require('../../src/server/server');
const { loadConfig } = require('../../src/server/config');
const { DataStore } = require('../../src/store/db');

async function start(t) {
  const store = new DataStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-view-')) }).init();
  const server = createServer({ config: loadConfig({}), store, auth: {}, scheduler: {}, publicDir: __dirname });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const get = (p) => fetch(`http://127.0.0.1:${server.address().port}${p}`);
  return { get, store, port: server.address().port };
}

test('view routes answer {success, data} on an empty store', async (t) => {
  const { get } = await start(t);
  for (const p of ['/api/day?date=2026-06-01', '/api/sleep', '/api/sleep?days=all', '/api/heatmap?days=all',
    '/api/body?days=7', '/api/workouts', '/api/workouts?limit=200&offset=0', '/api/heart-rhythm', '/api/training?days=abc']) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
    const body = await r.json();
    assert.equal(body.success, true, p);
    assert.ok(body.data, p);
  }
});

test('bad input is 400, an unknown ECG 404', async (t) => {
  const { get } = await start(t);
  const bad = ['/api/day', '/api/day?date=2026-02-30', '/api/day?date=junk', '/api/day?date=9999-12-31',
    '/api/workouts?limit=201', '/api/workouts?limit=0', '/api/workouts?limit=x', '/api/workouts?offset=-1',
    '/api/workouts?offset=1.5', '/api/heart-rhythm/ecg', '/api/export', '/api/export?dataset=token&format=csv',
    '/api/export?dataset=constructor&format=csv', '/api/export?dataset=daily&format=xml',
    '/api/export?dataset=daily', '/api/export?dataset=daily&format=csv&from=junk',
    '/api/export?dataset=daily&format=csv&from=2026-06-02&to=2026-06-01'];
  for (const p of bad) {
    const r = await get(p);
    assert.equal(r.status, 400, p);
    assert.equal((await r.json()).success, false, p);
  }
  assert.equal((await get('/api/heart-rhythm/ecg?id=nope')).status, 404);
});

test('one ECG with its waveform, by an id containing slashes', async (t) => {
  const { get, store } = await start(t);
  store.upsertEcg([{ id: 'users/1/x', start: '2026-06-01T00:00:00Z', samplingHz: 2, waveform: [1, 2] }]);
  const body = await (await get(`/api/heart-rhythm/ecg?id=${encodeURIComponent('users/1/x')}`)).json();
  assert.deepEqual(body.data.waveform, [1, 2]);
});

test('export is a downloadable attachment', async (t) => {
  const { get, store } = await start(t);
  store.upsertStepMinutes([{ minute: '2026-06-01T10:00Z', steps: 3 }]);
  const csv = await get('/api/export?dataset=steps&format=csv&from=2026-06-01&to=2026-06-01');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.equal(csv.headers.get('content-disposition'), 'attachment; filename="fitbit-steps_2026-06-01_2026-06-01.csv"');
  assert.equal(csv.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await csv.text(), 'minute,steps\r\n2026-06-01T10:00Z,3\r\n');
  const json = await get('/api/export?dataset=steps&format=json');
  assert.equal(json.headers.get('content-disposition'), 'attachment; filename="fitbit-steps.json"');
  assert.deepEqual(await json.json(), [{ minute: '2026-06-01T10:00Z', steps: 3 }]);
});

test('insights carry the tracker and a heart rhythm notice; days=all is everything', async (t) => {
  const { get, store } = await start(t);
  store.upsertDailyMetric('2000-01-01', { steps: 1 });
  store.upsertDailyMetric('2026-06-01', { steps: 2 });
  store.setSetting('tracker', { name: 'Charge 6' });
  const start14 = new Date(Date.now() - 86400000).toISOString();
  store.upsertIrn([{ id: 'n', start: start14 }]);
  const { data } = await (await get('/api/insights?days=all')).json();
  assert.deepEqual(data.tracker, { name: 'Charge 6' });
  assert.deepEqual(data.notice, { type: 'irn', id: 'n', start: start14, result: null });
  assert.equal(data.dashboard.activity.steps.series.length, 2);
  const trends = (await (await get('/api/trends?days=all')).json()).data;
  assert.equal(trends.metrics.length, 2);
});

test('an export that fails at once is a 500, not a file', async (t) => {
  const { get, store } = await start(t);
  store.getSamplePage = () => { throw new Error('disk /secret'); };
  const r = await get('/api/export?dataset=steps&format=csv');
  assert.equal(r.status, 500);
  assert.equal(r.headers.get('content-disposition'), null);
  assert.deepEqual(await r.json(), { success: false, message: 'Internal error' });
});

test('an export that fails part way cannot look complete', async (t) => {
  const { get, store } = await start(t);
  const rows = [];
  for (let i = 0; i < 6000; i++) {
    rows.push({ minute: `${new Date(Date.UTC(2026, 5, 1) + i * 60000).toISOString().slice(0, 16)}Z`, steps: i });
  }
  store.upsertStepMinutes(rows);
  const page = store.getSamplePage.bind(store);
  let calls = 0;
  store.getSamplePage = (...args) => {
    if (calls++) throw new Error('boom');
    return page(...args);
  };
  const r = await get('/api/export?dataset=steps&format=csv');
  assert.equal(r.status, 200);
  await assert.rejects(r.text());
});

test('the heart rhythm notice does not depend on daily metrics', async (t) => {
  const { get, store } = await start(t);
  const at = new Date(Date.now() - 86400000).toISOString();
  store.upsertIrn([{ id: 'n', start: at }]);
  const { data } = await (await get('/api/insights')).json();
  assert.deepEqual(data.notice, { type: 'irn', id: 'n', start: at, result: null });
  assert.equal(data.dashboard, null);
  assert.deepEqual(data.scores, { date: null, today: null, series: [] });
});

test('an export over HTTP/1.0 is a 505; other routes still answer', async (t) => {
  const { port } = await start(t);
  const get10 = (p) => new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`GET ${p} HTTP/1.0\r\nHost: localhost\r\n\r\n`);
    });
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => { text += chunk; });
    socket.on('error', reject);
    socket.on('end', () => {
      const [head, body] = text.split('\r\n\r\n');
      resolve({ head, status: Number(head.split(' ')[1]), body });
    });
  });
  const r = await get10('/api/export?dataset=steps&format=csv');
  assert.equal(r.status, 505);
  assert.doesNotMatch(r.head, /content-disposition/i);
  assert.deepEqual(JSON.parse(r.body), {
    success: false, message: 'Exports need HTTP/1.1. Behind nginx, set `proxy_http_version 1.1;`',
  });
  assert.equal((await get10('/api/settings')).status, 200);
});

// Records of every dated kind on each of `dates`, at midday UTC.
function seedDays(store, dates = ['2026-06-01', '2026-06-05', '2026-06-10']) {
  for (const date of dates) {
    store.upsertDailyMetric(date, {
      steps: 100, restingHr: 60, hrAvg: 70, azmTotal: 5, sleepDurationMin: 420, sleepStart: `${date}T00:00:00Z`,
      sleepEnd: `${date}T07:00:00Z`, skinTempC: 33, bodyFatPct: 20,
    });
    store.saveScores(date, { load: 8, recovery: 50 });
    store.upsertSleepSessions([{
      start: `${date}T00:00:00Z`, end: `${date}T07:00:00Z`, durationMin: 420, asleepMin: 400, stages: {}, nap: false,
    }], 'UTC');
    store.upsertSpo2([{ ts: `${date}T03:00:00Z`, value: 95 }]);
    store.upsertWorkouts([{ id: date, start: `${date}T12:00:00Z` }]);
    store.upsertBody([{ ts: `${date}T12:00:00Z`, weightKg: 80, heightCm: 180 }]);
    store.upsertStepMinutes([{ minute: `${date}T12:00Z`, steps: 10 }]);
  }
  store.setSetting('lastExercise', { workouts: [...dates].reverse().map((d) => ({ id: d, start: `${d}T12:00:00Z` })) });
}
const DATED = ['insights', 'trends', 'sleep', 'heatmap', 'body', 'training', 'workouts'];
// Every listed route's body for one query string, each answering 200.
async function allRoutes(get, query) {
  const out = {};
  for (const name of DATED) {
    const r = await get(`/api/${name}?${query}`);
    assert.equal(r.status, 200, `${name}?${query}`);
    out[name] = (await r.json()).data;
  }
  return out;
}
// The data without the two parts that tell when it was synced.
const dated = (data) => {
  const { sync, ...rest } = data ?? {};
  if (rest.dashboard) rest.dashboard = { ...rest.dashboard, meta: { ...rest.dashboard.meta, generatedAt: null } };
  return JSON.stringify(Array.isArray(data) ? data : rest);
};

test('date: no listed route returns anything dated after it', async (t) => {
  const { get, store } = await start(t);
  seedDays(store);
  for (const days of ['30', 'all']) {
    const data = await allRoutes(get, `date=2026-06-07&days=${days}`);
    for (const name of DATED) {
      assert.doesNotMatch(dated(data[name]), /2026-06-(0[89]|10)/, `${name} days=${days}`);
      assert.match(dated(data[name]), /2026-06-05/, `${name} days=${days}`);
    }
    assert.equal(data.insights.scores.date, '2026-06-05');
    assert.equal(data.insights.compare.date, '2026-06-05');
    assert.equal(data.insights.dashboard.recovery.restingHeartRate.latest.date, '2026-06-05');
    assert.deepEqual(data.insights.dashboard.exercise.workouts.map((w) => w.id), ['2026-06-05', '2026-06-01']);
    assert.equal(data.trends.range.end, '2026-06-07');
    assert.equal(data.heatmap.days.at(-1).date, '2026-06-07');
    assert.equal(data.training.at(-1).date, '2026-06-07');
    assert.equal(data.sleep.regularity.days.at(-1).date, '2026-06-07');
    assert.equal(data.workouts.total, 2);
    assert.deepEqual(data.workouts.workouts.map((w) => w.id), ['2026-06-05', '2026-06-01']);
  }
});

test('date: a range counts back from the picked date', async (t) => {
  const { get, store } = await start(t);
  seedDays(store);
  const data = await allRoutes(get, 'date=2026-06-07&days=3');
  assert.deepEqual(data.trends.metrics.map((m) => m.date), ['2026-06-05']);
  assert.deepEqual(data.sleep.nights.map((n) => n.date), ['2026-06-05']);
  assert.deepEqual(data.body.weight.map((w) => w.date), ['2026-06-05']);
  assert.deepEqual(data.body.bodyFat.map((w) => w.date), ['2026-06-05']);
  assert.deepEqual(data.training.map((r) => r.date), ['2026-06-05', '2026-06-06', '2026-06-07']);
  assert.deepEqual(data.heatmap.days.map((r) => r.date), ['2026-06-05', '2026-06-06', '2026-06-07']);
  assert.deepEqual(data.insights.dashboard.activity.steps.series.map((s) => s.date), ['2026-06-05']);
});

test('date: the records of the picked date itself are included', async (t) => {
  const { get, store } = await start(t);
  seedDays(store);
  const data = await allRoutes(get, 'date=2026-06-05');
  assert.equal(data.insights.scores.date, '2026-06-05');
  assert.equal(data.trends.metrics.at(-1).date, '2026-06-05');
  assert.equal(data.sleep.nights.at(-1).date, '2026-06-05');
  assert.equal(data.heatmap.days.at(-1).hours[12], 10);
  assert.equal(data.body.weight.at(-1).date, '2026-06-05');
  assert.equal(data.body.bodyFat.at(-1).date, '2026-06-05');
  assert.equal(data.training.at(-1).load, 8);
  assert.equal(data.workouts.total, 2);
});

test('date: before all data every route is empty; after it is as without', async (t) => {
  const { get, store } = await start(t);
  seedDays(store);
  for (const days of ['30', 'all']) {
    const data = await allRoutes(get, `date=2026-01-01&days=${days}`);
    assert.equal(data.insights, null);
    assert.deepEqual([data.trends.metrics, data.trends.scores], [[], []]);
    assert.deepEqual([data.sleep.nights, data.sleep.timeline, data.sleep.skinTemp, data.sleep.spo2Night,
      data.sleep.regularity], [[], [], [], [], { days: [], sri: null }]);
    assert.deepEqual(data.heatmap, { days: [] });
    assert.deepEqual(data.body, { bodyFat: [], weight: [], height: null, bmi: [] });
    assert.deepEqual(data.training, []);
    assert.deepEqual(data.workouts, { total: 0, workouts: [] });
    assert.deepEqual(await allRoutes(get, `date=2026-07-01&days=${days}`), await allRoutes(get, `days=${days}`));
  }
  const latest = await allRoutes(get, 'days=all');
  assert.equal(latest.insights.scores.date, '2026-06-10');
  assert.equal(latest.workouts.total, 3);
});

test('date: the heart rhythm notice does not change with it', async (t) => {
  const { get, store } = await start(t);
  seedDays(store);
  const at = new Date(Date.now() - 86400000).toISOString();
  store.upsertIrn([{ id: 'n', start: at }]);
  for (const query of ['', 'date=2026-06-07', 'date=2026-01-01']) {
    const { data } = await (await get(`/api/insights?${query}`)).json();
    assert.deepEqual(data.notice, { type: 'irn', id: 'n', start: at, result: null }, query);
    if (query.endsWith('01-01')) assert.equal(data.dashboard, null);
  }
});

test('date: workouts end at midnight of the configured time zone', async (t) => {
  const { get, store } = await start(t);
  store.setSetting('timeZone', 'America/New_York'); // UTC-4 in June
  store.upsertWorkouts([
    { id: 'in', start: '2026-06-08T03:59:59Z' }, { id: 'out', start: '2026-06-08T04:00:00Z' },
  ]);
  store.setSetting('lastExercise', { workouts: store.getWorkouts() });
  store.upsertDailyMetric('2026-06-07', { steps: 1 });
  store.upsertDailyMetric('2026-06-09', { steps: 1 });
  const page = (await (await get('/api/workouts?date=2026-06-07&limit=1')).json()).data;
  assert.equal(page.total, 1);
  assert.deepEqual(page.workouts.map((w) => w.id), ['in']);
  const next = (await (await get('/api/workouts?date=2026-06-07&offset=1')).json()).data;
  assert.deepEqual(next, { total: 1, workouts: [] });
  const insights = (await (await get('/api/insights?date=2026-06-07')).json()).data;
  assert.deepEqual(insights.dashboard.exercise.workouts.map((w) => w.id), ['in']);
});

test('date: anything but a real date is 400 on every listed route', async (t) => {
  const { get } = await start(t);
  const bad = ['junk', '2026-02-30', '', '9999-12-31', '2026-06-01%27%20OR%201=1--', '2026-6-1'];
  for (const name of DATED) {
    for (const value of bad) {
      const r = await get(`/api/${name}?date=${value}`);
      assert.equal(r.status, 400, `${name} ${value}`);
      assert.equal((await r.json()).success, false);
    }
  }
});

const longTerm = async (get, query = '') => {
  const r = await get(`/api/long-term${query}`);
  assert.equal(r.status, 200, query);
  return (await r.json()).data;
};

test('long-term: an empty store, and a bad date', async (t) => {
  const { get } = await start(t);
  assert.deepEqual(await longTerm(get), {
    end: null, workDays: [1, 2, 3, 4, 5], weeks: [], months: [], monthChange: {}, weekdays: [],
  });
  for (const value of ['junk', '2026-02-30', '']) {
    assert.equal((await get(`/api/long-term?date=${value}`)).status, 400, value);
  }
});

test('long-term: every row field is read from the store, in local time', async (t) => {
  const { get, store } = await start(t);
  store.setSetting('timeZone', 'America/New_York'); // UTC-4 in June
  store.setSetting('workDays', [5, 1]);
  // Four nights ending on Saturdays, 23:00 to 07:00 local.
  for (const date of ['2026-06-06', '2026-06-13', '2026-06-20', '2026-06-27']) {
    store.upsertSleepSessions([{
      start: `${date}T03:00:00Z`, end: `${date}T11:00:00Z`, durationMin: 480, asleepMin: 432, stages: {}, nap: false,
    }], 'America/New_York');
    store.upsertDailyMetric(date, { steps: 100, restingHr: 60, hrv: 40, azmTotal: 5 });
    store.saveScores(date, { load: 8, recovery: 50, sleep: 90 });
    store.upsertBody([{ ts: `${date}T12:00:00Z`, weightKg: 90 }, { ts: `${date}T23:00:00Z`, weightKg: 80 }]);
  }
  // A nap-only date has no bedtime, wake or time asleep.
  store.upsertSleepSessions([{
    start: '2026-06-28T17:00:00Z', end: '2026-06-28T18:00:00Z', durationMin: 60, asleepMin: 50, stages: {}, nap: true,
  }], 'America/New_York');
  const data = await longTerm(get);
  assert.equal(data.end, '2026-06-28');
  assert.deepEqual(data.workDays, [5, 1]);
  const saturday = data.weekdays.find((w) => w.weekday === 6);
  assert.deepEqual(saturday.values, {
    steps: 100, asleepMin: 432, restingHr: 60, hrv: 40, azm: 5, load: 8,
    bedtime: 1380, wake: 420, efficiency: 90, sleepScore: 90, recovery: 50,
  });
  const sunday = data.weekdays.find((w) => w.weekday === 0);
  assert.deepEqual([sunday.counts.asleepMin, sunday.counts.bedtime, sunday.counts.wake], [0, 0, 0]);
  assert.equal(data.months.at(-1).counts.weight, 4);
  assert.equal(data.months.at(-1).counts.asleepMin, 4);
  assert.equal(data.weeks.length, 26);

  // A past date reads nothing later.
  const past = await longTerm(get, '?date=2026-06-13');
  assert.equal(past.end, '2026-06-13');
  assert.equal(past.months.at(-1).counts.steps, 2);
  assert.equal(past.months.at(-1).counts.weight, 2);
  assert.equal(past.weekdays.find((w) => w.weekday === 6).counts.asleepMin, 2);
});

test('long-term: today\'s steps are left out, its resting heart rate is not', async (t) => {
  const { get, store } = await start(t);
  store.upsertDailyMetric(new Date().toISOString().slice(0, 10), { steps: 100, restingHr: 60 });
  const { counts } = (await longTerm(get)).months.at(-1);
  assert.deepEqual([counts.steps, counts.restingHr], [0, 1]);
});

test('long-term: a weighing on the first local day of the oldest month counts', async (t) => {
  const { get, store } = await start(t);
  store.setSetting('timeZone', 'Pacific/Auckland'); // UTC+12 in July
  store.upsertBody([{ ts: '2025-06-30T13:00:00Z', weightKg: 80 }]);
  store.upsertDailyMetric('2026-06-01', { steps: 1 });
  const first = (await longTerm(get)).months[0];
  assert.deepEqual([first.month, first.counts.weight], ['2025-07', 1]);
});
