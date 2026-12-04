const { test } = require('node:test');
const assert = require('node:assert');
const { listAll, withRetry, createFetchers } = require('../../src/google/health-client');
const p = require('../../src/google/parsers');

const fail = (status, extra) => Object.assign(new Error(`HTTP ${status}`), { status, ...extra });

test('listAll follows nextPageToken', async () => {
  const paths = [];
  const call = async (_m, path) => {
    paths.push(path);
    return paths.length === 1 ? { dataPoints: [1], nextPageToken: 'a b' } : { dataPoints: [2] };
  };
  assert.deepEqual(await listAll(call, 'sleep', { pageSize: 25 }), [1, 2]);
  assert.match(paths[1], /pageToken=a%20b/);
});

test('retry honours Retry-After, backs off, and gives up after 3 retries', async () => {
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  let n = 0;
  const flaky = withRetry(async () => {
    n += 1;
    if (n === 1) throw fail(429, { retryAfter: 7 });
    if (n === 2) throw fail(503);
    if (n === 3) throw new Error('ECONNRESET');
    return 'ok';
  }, { sleep });
  assert.equal(await flaky(), 'ok');
  assert.deepEqual(waits, [7000, 2000, 4000]);

  n = 0;
  const down = withRetry(async () => { n += 1; throw fail(500); }, { sleep });
  await assert.rejects(down(), /500/);
  assert.equal(n, 4);
});

test('retry does not retry refusals or very long waits', async () => {
  for (const error of [fail(400), fail(403), fail(429, { retryAfter: 3600 })]) {
    let n = 0;
    const call = withRetry(async () => { n += 1; throw error; }, { sleep: async () => {} });
    await assert.rejects(call());
    assert.equal(n, 1);
  }
});

const hr = (time, bpm) => ({ heartRate: { sampleTime: { physicalTime: time }, beatsPerMinute: bpm } });
test('heart rate samples become one-minute rows', () => {
  assert.deepEqual(p.heartRateMinutes([
    hr('2026-06-22T10:00:01Z', '60'), hr('2026-06-22T10:00:59.5Z', '70'), hr('2026-06-22T10:01:00Z', '80'), hr('2026-06-22T10:02:00Z'),
  ]), [
    { minute: '2026-06-22T10:00Z', avg: 65, min: 60, max: 70, n: 2 },
    { minute: '2026-06-22T10:01Z', avg: 80, min: 80, max: 80, n: 1 },
  ]);
});
test('step intervals are summed per minute', () => {
  const s = (time, count) => ({ steps: { interval: { startTime: time }, count } });
  assert.deepEqual(p.stepMinutes([s('2026-06-22T10:00:00Z', '10'), s('2026-06-22T10:00:30Z', '5')]),
    [{ minute: '2026-06-22T10:00Z', steps: 15 }]);
});
test('sleep sessions know naps and use the summary when present', () => {
  const dp = (metadata, summary) => ({ sleep: {
    interval: { startTime: '2026-06-21T22:00:00Z', endTime: '2026-06-22T06:00:00Z' }, metadata, summary,
    stages: [{ type: 'ASLEEP', startTime: '2026-06-21T22:00:00Z', endTime: '2026-06-22T05:00:00Z' }],
  } });
  assert.equal(p.sleepSession(dp({ nap: true })).nap, true);
  assert.equal(p.sleepSession(dp({})).asleepMin, 420);
  assert.equal(p.sleepSession(dp({}, { minutesAsleep: '400' })).asleepMin, 400);
});
test('body, temperature, heart rhythm and device parsers', () => {
  assert.deepEqual(p.weight({ weight: { sampleTime: { physicalTime: '2026-06-22T07:00:00Z' }, weightGrams: 72400 } }),
    { ts: '2026-06-22T07:00:00Z', weightKg: 72.4, heightCm: null });
  assert.equal(p.height({ height: { sampleTime: { physicalTime: 't' }, heightMillimeters: '1800' } }).heightCm, 180);
  assert.deepEqual(p.skinTemperature({ dailySleepTemperatureDerivations: {
    date: { year: 2026, month: 6, day: 2 }, nightlyTemperatureCelsius: 34.1, baselineTemperatureCelsius: 33.9 } }),
  { date: '2026-06-02', skinTempC: 34.1, skinTempBaselineC: 33.9 });
  const e = p.ecg({ name: 'n1', electrocardiogram: { interval: { startTime: 's' }, beatsPerMinuteAvg: '64',
    resultClassification: 'NORMAL_SINUS_RHYTHM', waveformSamples: [1, 2], samplingFrequencyHertz: 250, millivoltsScalingFactor: 100 } });
  assert.deepEqual(e, { id: 'n1', start: 's', avgHr: 64, result: 'NORMAL_SINUS_RHYTHM', samplingHz: 250, scaling: 100, waveform: [1, 2] });
  const d = p.tracker([{ deviceType: 'SCALE' }, { deviceType: 'TRACKER', deviceVersion: 'Charge 6', batteryLevel: 55, lastSyncTime: 't', macAddress: 'aa' }]);
  assert.deepEqual(d, { name: 'Charge 6', batteryLevel: 55, batteryStatus: null, lastSyncTime: 't' });
});

test('fetchers filter by range and limit samples to wearables', async () => {
  const paths = [];
  const f = createFetchers('t', { request: async (_t, _m, path) => { paths.push(decodeURIComponent(path)); return {}; } });
  await f.heartRate('2026-06-22T00:00:00.000Z', '2026-06-23T00:00:00.000Z');
  assert.match(paths[0], /heart_rate\.sample_time\.physical_time >= "2026-06-22T00:00:00.000Z" AND heart_rate\.sample_time\.physical_time < "2026-06-23/);
  assert.match(paths[0], /google-wearables/);
  await f.workouts('2026-06-01', '2026-06-23');
  assert.match(paths[1], /exercise\.interval\.civil_start_time >= "2026-06-01"/);
  assert.match(paths[1], /pageSize=25/);
  await f.skinTemperature('2026-06-01', '2026-06-23');
  assert.match(paths[2], /daily_sleep_temperature_derivations\.date >= "2026-06-01"/);
});
test('daily totals merge by date', async () => {
  const day = { date: { year: 2026, month: 6, day: 22 } };
  const replies = {
    distance: { distance: { millimetersSum: '1500000' } }, 'total-calories': { totalCalories: { kcalSum: 2100.4 } },
    'sedentary-period': { sedentaryPeriod: { durationSum: '36000s' } },
    'active-minutes': { activeMinutes: { activeMinutesRollupByActivityLevel: [{ activityLevel: 'LIGHT', activeMinutesSum: '90' }] } },
  };
  const f = createFetchers('t', { request: async (_t, _m, path) => {
    const type = path.split('/')[5];
    return { rollupDataPoints: [{ civilStartTime: day, ...replies[type] }] };
  } });
  assert.deepEqual(await f.totals('2026-06-22', '2026-06-23'),
    [{ date: '2026-06-22', distanceM: 1500, totalKcal: 2100, sedentaryMin: 600, activeMinutes: { LIGHT: 90 } }]);
});

test('a workout without an id or start is skipped', () => {
  assert.equal(p.workout({ exercise: { exerciseType: 'RUN' } }), null);
  assert.equal(p.workout({ name: 'n', exercise: {} }).id, 'n');
});

function totalsFetcher(refused, status = 403) {
  const day = { date: { year: 2026, month: 6, day: 22 } };
  const replies = {
    distance: { distance: { millimetersSum: '1500000' } }, 'total-calories': { totalCalories: { kcalSum: 2100 } },
    'sedentary-period': { sedentaryPeriod: { durationSum: '600s' } }, 'active-minutes': {},
  };
  return createFetchers('t', { request: async (_t, _m, path) => {
    const type = path.split('/')[5];
    if (refused.includes(type)) throw fail(status);
    return { rollupDataPoints: [{ civilStartTime: day, ...replies[type] }] };
  } });
}

test('totals: a refused type does not lose the others', async () => {
  for (const [type, key] of [['distance', 'distanceM'], ['total-calories', 'totalKcal'], ['sedentary-period', 'sedentaryMin']]) {
    const [row] = await totalsFetcher([type]).totals('2026-06-22', '2026-06-23');
    assert.equal(row[key], undefined);
    assert.equal(Object.keys(row).length, 3, type);
    assert.deepEqual((await totalsFetcher([type]).totals('2026-06-22', '2026-06-23')).refused, [type]);
  }
});

test('totals: fails when every type is refused, or on a transient error', async () => {
  const all = ['distance', 'total-calories', 'sedentary-period', 'active-minutes'];
  await assert.rejects(totalsFetcher(all).totals('2026-06-22', '2026-06-23'), { status: 403 });
  await assert.rejects(totalsFetcher(['distance'], 500).totals('2026-06-22', '2026-06-23'), { status: 500 });
});

function recording(reply = () => ({})) {
  const requests = [];
  const f = createFetchers('t', { request: async (_t, method, path, body) => {
    requests.push({ method, path: decodeURIComponent(path), body });
    return reply(requests.length);
  } });
  return { f, requests };
}

test('HRV samples are listed from wearables by instant', async () => {
  const { f, requests } = recording();
  await f.hrvSamples('2026-06-22T00:00:00.000Z', '2026-06-23T00:00:00.000Z');
  const [{ path }] = requests;
  assert.match(path, /dataTypes\/heart-rate-variability\/dataPoints/);
  assert.match(path, /google-wearables/);
  assert.match(path, /heart_rate_variability\.sample_time\.physical_time >= "2026-06-22T00:00:00.000Z" AND heart_rate_variability\.sample_time\.physical_time < "2026-06-23T00:00:00.000Z"/);
});

test('sleep breathing rate: UTC midnights from wearables, the latest summary of a date wins', async () => {
  const summary = (day, physicalTime, rate) => ({ respiratoryRateSleepSummary: {
    sampleTime: { physicalTime, civilTime: { date: { year: 2026, month: 6, day } } },
    fullSleepStats: { breathsPerMinute: rate },
  } });
  const { f, requests } = recording(() => ({ dataPoints: [
    summary(21, '2026-06-21T06:00:00Z', 13),
    summary(22, '2026-06-22T09:00:00Z', 15),
    summary(22, '2026-06-22T06:00:00Z', 14),
  ] }));
  const rows = await f.respiratorySleep('2026-06-01', '2026-06-23');
  assert.match(requests[0].path, /dataTypes\/respiratory-rate-sleep-summary\/dataPoints/);
  assert.match(requests[0].path, /google-wearables/);
  assert.match(requests[0].path, /respiratory_rate_sleep_summary\.sample_time\.physical_time >= "2026-06-01T00:00:00Z" AND respiratory_rate_sleep_summary\.sample_time\.physical_time < "2026-06-23T00:00:00Z"/);
  assert.deepEqual(rows.map((r) => [r.date, r.respSleep.full]), [['2026-06-21', 13], ['2026-06-22', 15]]);
});

test('heart rate zones are filtered by date', async () => {
  const { f, requests } = recording();
  await f.hrZones('2026-06-01', '2026-06-23');
  assert.match(requests[0].path, /dataTypes\/daily-heart-rate-zones\/dataPoints/);
  assert.match(requests[0].path, /daily_heart_rate_zones\.date >= "2026-06-01" AND daily_heart_rate_zones\.date < "2026-06-23"/);
});

test('zone time is rolled up at most 14 days a request', async () => {
  const { f, requests } = recording((n) => (n === 1 ? { rollupDataPoints: [{
    civilStartTime: { date: { year: 2026, month: 6, day: 1 } },
    timeInHeartRateZone: { timeInHeartRateZones: [{ heartRateZone: 'PEAK', duration: '120s' }] },
  }] } : {}));
  const rows = await f.zoneTime('2026-06-01', '2026-06-21');
  assert.deepEqual(requests.map((r) => r.method), ['POST', 'POST']);
  assert.match(requests[0].path, /time-in-heart-rate-zone\/dataPoints:dailyRollUp/);
  const day = (d) => ({ date: { year: 2026, month: 6, day: d } });
  assert.deepEqual(requests.map((r) => r.body.range), [{ start: day(1), end: day(15) }, { start: day(15), end: day(21) }]);
  assert.deepEqual(rows, [{ date: '2026-06-01', zoneMin: { light: null, moderate: null, vigorous: null, peak: 2 } }]);
});
