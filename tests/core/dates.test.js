const { test } = require('node:test');
const assert = require('node:assert');
const { localDate, dayBounds } = require('../../src/core/dates');

test('localDate crosses midnight both ways', () => {
  assert.equal(localDate('2026-06-21T23:30:00Z', 'Pacific/Auckland'), '2026-06-22');
  assert.equal(localDate('2026-06-22T03:00:00Z', 'America/New_York'), '2026-06-21');
});
test('localDate across DST change', () =>
  assert.equal(localDate('2026-03-29T23:30:00Z', 'Europe/London'), '2026-03-30'));

test('dayBounds: UTC by default', () =>
  assert.deepEqual(dayBounds('2026-12-03'), ['2026-12-03T00:00:00.000Z', '2026-12-04T00:00:00.000Z']));
test('dayBounds: 23 hour and 25 hour days', () => {
  assert.deepEqual(dayBounds('2026-03-29', 'Europe/London'), ['2026-03-29T00:00:00.000Z', '2026-03-29T23:00:00.000Z']);
  assert.deepEqual(dayBounds('2026-10-25', 'Europe/London'), ['2026-10-24T23:00:00.000Z', '2026-10-26T00:00:00.000Z']);
});
test('dayBounds: zone ahead of UTC', () =>
  assert.deepEqual(dayBounds('2026-12-03', 'Pacific/Auckland'), ['2026-12-02T11:00:00.000Z', '2026-12-03T11:00:00.000Z']));
test('dayBounds: midnight skipped by DST starts at the first instant of the day', () =>
  assert.deepEqual(dayBounds('2026-09-06', 'America/Santiago'), ['2026-09-06T04:00:00.000Z', '2026-09-07T03:00:00.000Z']));
