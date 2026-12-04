const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DataStore } = require('../../src/store/db');
const { csvField, exportChunks, DATASETS } = require('../../src/core/export');

function open(t) {
  const store = new DataStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-x-')) }).init();
  t.after(() => store.close());
  return store;
}
const collect = async (store, options) => {
  const chunks = [];
  for await (const chunk of exportChunks(store, { timeZone: 'UTC', ...options })) chunks.push(chunk);
  return chunks;
};

test('CSV fields are quoted and formulas are neutralised', () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('a\rb'), '"a\rb"');
  assert.equal(csvField('a\nb'), '"a\nb"');
  for (const s of ['=1+1', '+1', '-1', '@x']) assert.equal(csvField(s), `'${s}`);
  assert.equal(csvField('=a,b'), `"'=a,b"`);
  assert.equal(csvField(-5), '-5');
  assert.equal(csvField(0), '0');
  assert.equal(csvField(false), 'false');
  assert.equal(csvField(null), '');
  assert.equal(csvField(undefined), '');
  assert.equal(csvField({ a: 1 }), '"{""a"":1}"');
});

test('every dataset exports from an empty store', async (t) => {
  const store = open(t);
  assert.deepEqual(DATASETS, ['daily', 'scores', 'sleep', 'workouts', 'heart-rate', 'steps', 'spo2', 'hrv-samples', 'body', 'ecg', 'irn']);
  for (const dataset of DATASETS) {
    assert.deepEqual(JSON.parse((await collect(store, { dataset, format: 'json' })).join('')), [], dataset);
    assert.match((await collect(store, { dataset, format: 'csv' })).join(''), /^[\w,]+\r\n$/, dataset);
  }
});

test('samples are streamed in chunks and filtered by local date', async (t) => {
  const store = open(t);
  const rows = [];
  for (let i = 0; i < 12000; i++) {
    rows.push({ minute: `${new Date(Date.UTC(2026, 5, 1) + i * 60000).toISOString().slice(0, 16)}Z`, steps: i });
  }
  store.upsertStepMinutes(rows);
  const all = await collect(store, { dataset: 'steps', format: 'json' });
  assert.ok(all.length > 3);
  assert.deepEqual(JSON.parse(all.join('')), rows);
  const csv = (await collect(store, { dataset: 'steps', format: 'csv', from: '2026-06-02', to: '2026-06-02' })).join('');
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines[0], 'minute,steps');
  assert.equal(lines.length, 1441);
  assert.equal(lines[1], '2026-06-02T00:00Z,1440');
});

test('records: columns, date filters and nested values', async (t) => {
  const store = open(t);
  store.upsertDailyMetric('2026-06-01', { steps: 5 });
  store.upsertDailyMetric('2026-06-02', { hrv: 40 });
  assert.equal((await collect(store, { dataset: 'daily', format: 'csv' })).join(''),
    'date,steps,hrv\r\n2026-06-01,5,\r\n2026-06-02,,40\r\n');
  assert.deepEqual(JSON.parse((await collect(store, { dataset: 'daily', format: 'json', from: '2026-06-02' })).join('')),
    [{ date: '2026-06-02', hrv: 40 }]);
  store.upsertWorkouts([
    { id: 'a', start: '2026-06-01T10:00:00Z', displayName: '=HYPERLINK("x")' },
    { id: 'b', start: '2026-06-03T10:00:00Z' },
  ]);
  const csv = (await collect(store, { dataset: 'workouts', format: 'csv', to: '2026-06-02' })).join('');
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  assert.equal(csv.trimEnd().split('\r\n').length, 2);
  store.upsertEcg([{ id: 'e', start: '2026-06-01T00:00:00Z', waveform: [1, -2] }]);
  assert.deepEqual(JSON.parse((await collect(store, { dataset: 'ecg', format: 'json' })).join(''))[0].waveform, [1, -2]);
});

test('paging from a date reads each page from one lower bound', async (t) => {
  const store = open(t);
  const rows = [];
  for (let i = 0; i < 13000; i++) {
    rows.push({ minute: `${new Date(Date.UTC(2026, 5, 1) + i * 60000).toISOString().slice(0, 16)}Z`, steps: i });
  }
  store.upsertStepMinutes(rows);
  const queries = [];
  const prepare = store.db.prepare.bind(store.db);
  store.db.prepare = (sql) => { queries.push(sql); return prepare(sql); };
  const out = JSON.parse((await collect(store, { dataset: 'steps', format: 'json', from: '2026-06-02' })).join(''));
  assert.deepEqual(out, rows.slice(1440));
  assert.equal(queries.length, 3);
  // Two lower bounds make SQLite scan again from the first one on every page.
  for (const sql of queries) assert.equal(sql.match(/minute >=? \?/g).length, 1, sql);
});

test('ECG CSV has one sample per row, so no cell outgrows a spreadsheet', async (t) => {
  const store = open(t);
  store.upsertEcg([
    { id: 'a', start: '2026-06-01T00:00:00Z', avgHr: 60, result: 'OK', samplingHz: 250, scaling: 100, waveform: new Array(7500).fill(-12) },
    { id: 'b', start: '2026-06-02T00:00:00Z', waveform: [] },
  ]);
  const lines = (await collect(store, { dataset: 'ecg', format: 'csv' })).join('').trimEnd().split('\r\n');
  assert.equal(lines[0], 'id,start,avgHr,result,samplingHz,scaling,sample,value');
  assert.equal(lines.length, 7502);
  assert.equal(lines[1], 'a,2026-06-01T00:00:00Z,60,OK,250,100,0,-12');
  assert.equal(lines.at(-1), 'b,2026-06-02T00:00:00Z,,,,,,');
});

test('sleep CSV has the minutes to fall asleep and after waking', async (t) => {
  const store = open(t);
  store.upsertSleepSessions([
    { start: '2026-06-01T00:00:00Z', end: '2026-06-01T08:00:00Z', asleepMin: 400, toSleepMin: 12, afterWakeMin: 0 },
    // Stored before these were read.
    { start: '2026-06-02T00:00:00Z', end: '2026-06-02T08:00:00Z', asleepMin: 390 },
  ], 'UTC');
  const [header, ...rows] = (await collect(store, { dataset: 'sleep', format: 'csv' })).join('').trimEnd().split('\r\n');
  assert.ok(header.includes('toSleepMin,afterWakeMin'));
  const at = header.split(',').indexOf('toSleepMin');
  assert.deepEqual(rows.map((row) => row.split(',').slice(at, at + 2)), [['12', '0'], ['', '']]);
});

test('HRV samples export with their columns, in pages', async (t) => {
  const store = open(t);
  const rows = Array.from({ length: 5001 }, (_, i) => ({
    ts: `${new Date(Date.UTC(2026, 5, 1) + i * 1000).toISOString().slice(0, 19)}Z`, rmssd: i, sdnn: null,
  }));
  store.upsertHrvSamples(rows);
  const [header, ...lines] = (await collect(store, { dataset: 'hrv-samples', format: 'csv' })).join('').trimEnd().split('\r\n');
  assert.equal(header, 'ts,rmssd,sdnn');
  assert.equal(lines.length, 5001);
  assert.equal(lines.at(-1), '2026-06-01T01:23:20Z,5000,');
});
