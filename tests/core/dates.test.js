const { test } = require('node:test');
const assert = require('node:assert');
const { localDate } = require('../../src/core/dates');

test('localDate crosses midnight both ways', () => {
  assert.equal(localDate('2026-06-21T23:30:00Z', 'Pacific/Auckland'), '2026-06-22');
  assert.equal(localDate('2026-06-22T03:00:00Z', 'America/New_York'), '2026-06-21');
});
test('localDate across DST change', () =>
  assert.equal(localDate('2026-03-29T23:30:00Z', 'Europe/London'), '2026-03-30'));
