const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const https = require('https');
const { EventEmitter } = require('events');
const { getDashboard, getTimeZone, request, createFetchers, SCOPES } = require('../../src/google/health-client');
const parsers = require('../../src/google/parsers');

const NOW = new Date('2026-06-21T23:30:00Z');

function fake(fail) {
  const calls = [];
  const request = async (_t, m, p, b) => {
    calls.push({ m, p, b });
    if (fail && p.includes(fail)) throw new Error('boom');
    return {};
  };
  return { calls, request };
}
const run = (request, days = 3) =>
  getDashboard({ days, accessToken: 't', timeZone: 'Pacific/Auckland', now: NOW, request });

test('roll-up range covers local today', async () => {
  const { calls, request } = fake();
  await run(request);
  const steps = calls.find((c) => c.p.includes('/steps/'));
  assert.deepEqual(steps.b.range.start.date, { year: 2026, month: 6, day: 20 });
  assert.deepEqual(steps.b.range.end.date, { year: 2026, month: 6, day: 23 });
});
test('long ranges are split into contiguous chunks', async () => {
  const { calls, request } = fake();
  await run(request, 30);
  const ranges = calls.filter((c) => c.p.includes('/steps/')).map((c) => c.b.range);
  assert.equal(ranges.length, 3);
  assert.deepEqual(ranges[0].end, ranges[1].start);
  assert.deepEqual(ranges[2].end.date, { year: 2026, month: 6, day: 23 });
});
test('sleep is filtered by wake date with the largest page Google allows', async () => {
  const { calls, request } = fake();
  await run(request);
  const path = decodeURIComponent(calls.find((c) => c.p.includes('/sleep/')).p);
  assert.match(path, /pageSize=25/);
  assert.match(path, /sleep\.interval\.civil_end_time >= "2026-06-20" AND sleep\.interval\.civil_end_time < "2026-06-23"/);
});
test('an explicit range is used for history', async () => {
  const { calls, request } = fake();
  await getDashboard({ accessToken: 't', request, start: '2025-01-01', end: '2025-01-31' });
  const path = decodeURIComponent(calls.find((c) => c.p.includes('daily-resting-heart-rate')).p);
  assert.match(path, /daily_resting_heart_rate\.date >= "2025-01-01" AND daily_resting_heart_rate\.date < "2025-01-31"/);
});
test('new scopes requested', () =>
  ['settings', 'ecg', 'irn'].forEach((n) => assert.ok(SCOPES.includes(`https://www.googleapis.com/auth/googlehealth.${n}.readonly`))));
test('one failing metric does not fail the dashboard', async () => {
  const d = await run(fake('/steps/').request);
  assert.ok(d.activity.steps.error); assert.ok(!d.recovery.hrv.error);
});
test('getTimeZone returns the setting, or null when absent, invalid or failing', async () => {
  const get = (request) => getTimeZone({ accessToken: 't', request });
  assert.equal(await get(async () => ({ timeZone: 'Europe/London' })), 'Europe/London');
  assert.equal(await get(async () => ({})), null);
  assert.equal(await get(async () => ({ timeZone: 'Mars/Base' })), null);
  assert.equal(await get(async () => { throw new Error('403'); }), null);
});

test('a request that gets no answer times out', async (t) => {
  t.mock.method(https, 'request', () => {
    const req = new EventEmitter();
    req.setTimeout = (ms, onTimeout) => { assert.equal(ms, 60000); setImmediate(onTimeout); };
    req.destroy = (e) => req.emit('error', e);
    req.end = () => {};
    return req;
  });
  const hung = request('t', 'GET', '/x');
  const guard = new Promise((_, reject) => setTimeout(reject, 500, new Error('still pending')).unref());
  await assert.rejects(Promise.race([hung, guard]), /timed out/);
});

// Point request() at a local server that answers as `handler` says.
async function localGoogle(t, handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address();
  t.mock.method(https, 'request', (options, onResponse) =>
    http.request({ ...options, hostname: '127.0.0.1', port }, onResponse));
}
const settles = (promise) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(reject, 2000, new Error('still pending')).unref()),
]);

test('a connection closed in the middle of a response rejects', async (t) => {
  await localGoogle(t, (_req, res) => {
    res.writeHead(200, { 'Content-Length': 100 });
    res.write('{"a":', () => setTimeout(() => res.socket.destroy(), 20));
  });
  await assert.rejects(settles(request('t', 'GET', '/x')), (e) => !e.status && /closed/.test(e.message));
});
test('a response that only trickles ends at the overall deadline', async (t) => {
  await localGoogle(t, (_req, res) => {
    res.writeHead(200);
    const drip = setInterval(() => res.write(' '), 10);
    res.on('close', () => clearInterval(drip));
  });
  await assert.rejects(settles(request('t', 'GET', '/x', undefined, { deadlineMs: 100 })),
    (e) => !e.status && /timed out/.test(e.message));
});
test('a complete response within the deadline resolves', async (t) => {
  await localGoogle(t, (_req, res) => res.end('{"a":1}'));
  assert.deepEqual(await settles(request('t', 'GET', '/x')), { a: 1 });
});
test('a character split across chunks arrives intact', async (t) => {
  const bytes = Buffer.from('{"name":"Zoë 💓"}');
  const cut = bytes.indexOf(0xc3) + 1; // inside "ë"
  await localGoogle(t, (_req, res) => {
    res.write(bytes.subarray(0, cut));
    setTimeout(() => res.end(bytes.subarray(cut)), 30);
  });
  assert.deepEqual(await settles(request('t', 'GET', '/x')), { name: 'Zoë 💓' });
});

test('the account id is the health user id, or null when Google does not tell', async () => {
  const { getAccountId } = require('../../src/google/health-client');
  const ok = async () => ({ name: 'users/1/identity', healthUserId: '42' });
  assert.equal(await getAccountId({ accessToken: 't', request: ok }), '42');
  // The resource name is the same for every account.
  assert.equal(await getAccountId({ accessToken: 't', request: async () => ({ name: 'users/me/identity' }) }), null);
  assert.equal(await getAccountId({ accessToken: 't', request: async () => { throw new Error('403'); } }), null);
});

// A getDashboard() call that answers each given data type with one point.
async function recoveryOf(values) {
  const types = { hrv: 'daily-heart-rate-variability', spo2: 'daily-oxygen-saturation' };
  const keys = { hrv: 'dailyHeartRateVariability', spo2: 'dailyOxygenSaturation' };
  const d = await run(async (_t, _m, p) => {
    const name = Object.keys(types).find((n) => p.includes(`/${types[n]}/`));
    if (!values[name]) return {};
    return { dataPoints: [{ [keys[name]]: { date: { year: 2026, month: 6, day: 21 }, ...values[name] } }] };
  });
  return d.recovery;
}

test('HRV and SpO2 points carry their detail', async () => {
  const r = await recoveryOf({
    hrv: {
      averageHeartRateVariabilityMilliseconds: 40, deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds: 55,
      entropy: 2.5, nonRemHeartRateBeatsPerMinute: '52',
    },
    spo2: { averagePercentage: 97, lowerBoundPercentage: 94, upperBoundPercentage: 99 },
  });
  assert.equal(r.hrv.latest.value, 40);
  assert.deepEqual(r.hrv.latest.extra, { hrvDeepRmssd: 55, hrvEntropy: 2.5, nonRemHr: 52 });
  assert.deepEqual(r.spo2.latest.extra, { spo2Low: 94, spo2High: 99 });
});
test('absent, empty and non-numeric detail gives no keys', async () => {
  const bare = await recoveryOf({
    hrv: { averageHeartRateVariabilityMilliseconds: 40 }, spo2: { averagePercentage: 97 },
  });
  assert.ok(!('extra' in bare.hrv.latest));
  assert.ok(!('extra' in bare.spo2.latest));
  const bad = await recoveryOf({
    hrv: {
      averageHeartRateVariabilityMilliseconds: 40, deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds: '',
      entropy: 'n/a', nonRemHeartRateBeatsPerMinute: null,
    },
    spo2: { averagePercentage: 97, lowerBoundPercentage: '', upperBoundPercentage: 99 },
  });
  assert.ok(!('extra' in bad.hrv.latest));
  assert.deepEqual(bad.spo2.latest.extra, { spo2High: 99 });
});
test('zero detail values are kept', async () => {
  const r = await recoveryOf({
    hrv: {
      averageHeartRateVariabilityMilliseconds: 40, deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds: 0,
      entropy: 0, nonRemHeartRateBeatsPerMinute: '0',
    },
    spo2: { averagePercentage: 97, lowerBoundPercentage: 0, upperBoundPercentage: 0 },
  });
  assert.deepEqual(r.hrv.latest.extra, { hrvDeepRmssd: 0, hrvEntropy: 0, nonRemHr: 0 });
  assert.deepEqual(r.spo2.latest.extra, { spo2Low: 0, spo2High: 0 });
});

// ---- device VO2 max and body fat ----
const civil = (day, month = 6) => ({ year: 2026, month, day });
const vo2Point = (day, vo2Max) => ({ dailyVo2Max: { date: civil(day), vo2Max } });
const fatPoint = (day, bodyFatPercentageAvg) => ({
  civilStartTime: { date: civil(day) }, bodyFat: { bodyFatPercentageAvg },
});
// Values that are no measurement.
const NOT_MEASURED = [undefined, null, '', 'soon', NaN, 0, '0', -1];

test('vo2Max lists daily-vo2-max by date and follows every page', async () => {
  const calls = [];
  const f = createFetchers('t', { request: async (_t, m, path) => {
    calls.push({ m, path: decodeURIComponent(path) });
    return calls.length === 1
      ? { dataPoints: [vo2Point(1, 42.5), vo2Point(2)], nextPageToken: 'next' }
      : { dataPoints: [vo2Point(3, '43')] };
  } });
  assert.deepEqual(await f.vo2Max('2026-06-01', '2026-06-04'),
    [{ date: '2026-06-01', vo2MaxDevice: 42.5 }, { date: '2026-06-03', vo2MaxDevice: 43 }]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].m, 'GET');
  assert.match(calls[0].path, /\/dataTypes\/daily-vo2-max\/dataPoints\?/);
  assert.match(calls[0].path, /daily_vo2_max\.date >= "2026-06-01" AND daily_vo2_max\.date < "2026-06-04"/);
});

test('a VO2 max point without a date or a measurement is dropped', () => {
  for (const value of NOT_MEASURED) assert.equal(parsers.deviceVo2(vo2Point(1, value)), null, String(value));
  assert.equal(parsers.deviceVo2({}), null);
  assert.equal(parsers.deviceVo2({ dailyVo2Max: { vo2Max: 42 } }), null);
});

test('bodyFat posts daily roll-ups in chunks and rounds to one decimal', async () => {
  const calls = [];
  const f = createFetchers('t', { request: async (_t, m, path, body) => {
    calls.push({ m, path, body });
    return calls.length === 1
      ? { rollupDataPoints: [fatPoint(1, 18.44), { civilStartTime: { date: civil(2) } }] }
      : { rollupDataPoints: [fatPoint(20, '19.96')] };
  } });
  assert.deepEqual(await f.bodyFat('2026-06-01', '2026-06-21'),
    [{ date: '2026-06-01', bodyFatPct: 18.4 }, { date: '2026-06-20', bodyFatPct: 20 }]);
  assert.deepEqual(calls.map((c) => [c.m, c.path]),
    Array(2).fill(['POST', '/v4/users/me/dataTypes/body-fat/dataPoints:dailyRollUp']));
  assert.deepEqual(calls[0].body.range, { start: { date: civil(1) }, end: { date: civil(15) } });
  assert.deepEqual(calls[1].body.range, { start: { date: civil(15) }, end: { date: civil(21) } });
});

test('a body fat day without a date or a measurement is dropped', () => {
  for (const value of NOT_MEASURED) assert.equal(parsers.bodyFatDay(fatPoint(1, value)), null, String(value));
  assert.equal(parsers.bodyFatDay({}), null);
  assert.equal(parsers.bodyFatDay({ bodyFat: { bodyFatPercentageAvg: 18 } }), null);
});

test('vo2Max and bodyFat throw what Google answers', async () => {
  for (const status of [400, 403, 404, 500]) {
    const f = createFetchers('t', { request: async () => { throw Object.assign(new Error('no'), { status }); } });
    await assert.rejects(f.vo2Max('2026-06-01', '2026-06-02'), { status });
    await assert.rejects(f.bodyFat('2026-06-01', '2026-06-02'), { status });
  }
});

test('respiratorySleep reads each stage and needs the full-sleep rate', () => {
  const sampleTime = { civilTime: { date: { year: 2026, month: 6, day: 1 } } };
  assert.deepEqual(parsers.respiratorySleep({ respiratoryRateSleepSummary: {
    sampleTime, fullSleepStats: { breathsPerMinute: 14.2 }, deepSleepStats: { breathsPerMinute: 13 },
    remSleepStats: { breathsPerMinute: 15.5 },
  } }), { date: '2026-06-01', respSleep: { full: 14.2, deep: 13, light: null, rem: 15.5 } });
  assert.equal(parsers.respiratorySleep({ respiratoryRateSleepSummary: { sampleTime, deepSleepStats: { breathsPerMinute: 13 } } }), null);
  assert.equal(parsers.respiratorySleep({}), null);
});

test('hrvSample needs a time and at least one value', () => {
  const sampleTime = { physicalTime: '2026-06-01T02:00:00Z' };
  const sample = (v) => parsers.hrvSample({ heartRateVariability: v });
  assert.deepEqual(sample({
    sampleTime, rootMeanSquareOfSuccessiveDifferencesMilliseconds: 42.5, standardDeviationMilliseconds: 60,
  }), { ts: sampleTime.physicalTime, rmssd: 42.5, sdnn: 60 });
  assert.deepEqual(sample({ sampleTime, standardDeviationMilliseconds: 60 }),
    { ts: sampleTime.physicalTime, rmssd: null, sdnn: 60 });
  assert.equal(sample({ sampleTime }), null);
  assert.equal(sample({ standardDeviationMilliseconds: 60 }), null);
  assert.equal(parsers.hrvSample({}), null);
});

test('hrZones reads int64 strings and ignores unknown zones', () => {
  const date = { year: 2026, month: 6, day: 1 };
  const zone = (heartRateZoneType, min, max) => ({ heartRateZoneType, minBeatsPerMinute: min, maxBeatsPerMinute: max });
  assert.deepEqual(parsers.hrZones({ dailyHeartRateZones: {
    date, heartRateZones: [zone('LIGHT', '100', '120'), zone('PEAK', '160', '220'), zone('OTHER', '1', '2')],
  } }), { date: '2026-06-01', hrZones: { light: { min: 100, max: 120 }, peak: { min: 160, max: 220 } } });
  assert.equal(parsers.hrZones({ dailyHeartRateZones: { date, heartRateZones: [] } }), null);
  assert.equal(parsers.hrZones({}), null);
});

test('zoneTimeDay turns durations into minutes and leaves absent zones null', () => {
  const civilStartTime = { date: { year: 2026, month: 6, day: 1 } };
  const day = (timeInHeartRateZones) => parsers.zoneTimeDay({ civilStartTime, timeInHeartRateZone: { timeInHeartRateZones } });
  assert.deepEqual(day([{ heartRateZone: 'LIGHT', duration: '600s' }]),
    { date: '2026-06-01', zoneMin: { light: 10, moderate: null, vigorous: null, peak: null } });
  assert.equal(day([]), null);
  assert.equal(day([{ heartRateZone: 'OTHER', duration: '600s' }]), null);
  assert.equal(parsers.zoneTimeDay({}), null);
});
