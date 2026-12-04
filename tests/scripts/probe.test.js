const { test } = require('node:test');
const assert = require('node:assert');
const { redact, redactMessage, targets } = require('../../scripts/probe');

test('redact keeps the shape and drops personal values', () => {
  const out = redact({ a: 'me@x.com', n: 72.4, d: [{ deviceId: 'abc' }], ok: true, none: null });
  assert.deepEqual(out, { a: 'x', n: 1, d: [{ deviceId: 'x' }], ok: true, none: null });
});
test('redact keeps dates, timestamps and enums only', () => {
  const keep = ['2026-06-22', '2026-06-22T23:10:00Z', '2026-06-22T23:10:00.123+01:00', 'AWAKE', 'SINUS_RHYTHM'];
  assert.deepEqual(redact(keep), keep);
  assert.deepEqual(redact(['A1B2C3D4', '3249', 'users/123/dataPoints/9', 'Europe/London', 'Charge 6', '2026-06-22 me']),
    ['x', 'x', 'x', 'x', 'x', 'x']);
});
test('error messages lose addresses and long ids', () =>
  assert.equal(redactMessage('users/1234567890 (me@x.com) lacks scope'), 'users/x (x) lacks scope'));

test('probe targets include the new data types', () => {
  const method = Object.fromEntries(targets().map((t) => [t.name, t.method]));
  for (const name of ['respiratory-rate-sleep-summary', 'heart-rate-variability', 'daily-heart-rate-zones']) {
    assert.equal(method[name], 'GET', name);
  }
  assert.equal(method['time-in-heart-rate-zone'], 'POST');
});
