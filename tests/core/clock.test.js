const { test } = require('node:test');
const assert = require('node:assert');
const { clockMinutes, circularMean, circularSd, clockGap, weekday } = require('../../src/core/clock');

test('clockMinutes: local time of day across a DST change', () => {
  assert.equal(clockMinutes('2026-03-29T01:30:00Z', 'Europe/London'), 150);
  assert.equal(clockMinutes('2026-12-04T00:00:00Z', 'UTC'), 0);
  assert.equal(clockMinutes('2026-12-04T23:59:59Z', 'UTC'), 1439);
});
test('circularMean wraps around midnight', () => {
  assert.equal(circularMean([1410, 30]), 0);
  assert.equal(circularMean([1380, 1400]), 1390);
});
test('circularMean: empty or opposite inputs give null', () => {
  assert.equal(circularMean([]), null);
  assert.equal(circularMean([0, 720]), null);
});
test('circularSd: sample SD of wrapped differences', () => {
  assert.ok(Math.abs(circularSd([1410, 30]) - 42.43) < 0.01);
  assert.equal(circularSd([600, 600]), 0);
});
test('circularSd: null under 2 values or without a mean', () => {
  assert.equal(circularSd([]), null);
  assert.equal(circularSd([30]), null);
  assert.equal(circularSd([0, 720]), null);
});
test('missing values are ignored, not read as midnight', () => {
  assert.equal(circularMean([null, undefined]), null);
  assert.equal(circularMean([null, 600]), 600);
  assert.equal(circularSd([null, 600]), null);
});
test('clockGap: shortest way round the clock', () => {
  assert.equal(clockGap(1430, 20), 30);
  assert.equal(clockGap(20, 1430), 30);
  assert.equal(clockGap(0, 720), 720);
});
test('weekday: 0 is Sunday', () => {
  assert.equal(weekday('2026-12-04'), 5);
  assert.equal(weekday('2026-12-06'), 0);
});
