const { test } = require('node:test');
const assert = require('node:assert');
const https = require('https');
const { EventEmitter } = require('events');
const { getDashboard, getTimeZone, request, SCOPES } = require('../../src/google/health-client');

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
