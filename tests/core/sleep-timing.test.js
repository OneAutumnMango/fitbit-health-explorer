const { test } = require('node:test');
const assert = require('node:assert');
const { sleepTiming } = require('../../src/core/sleep-timing');
const { addDays } = require('../../src/core/baselines');
const { weekday } = require('../../src/core/clock');

const DATE = '2026-12-04'; // a Friday
const OPTIONS = { date: DATE, workDays: [1, 2, 3, 4, 5], needMin: 480, timeZone: 'UTC' };
const run = (sessions, options = {}) => sleepTiming(sessions, { ...OPTIONS, ...options });

// A night of 8 hours ending on `date`: 23:00-07:00, or 01:00-09:00 when late.
const night = (date, { late = false, ...fields } = {}) => ({
  date,
  start: late ? `${date}T01:00:00Z` : `${addDays(date, -1)}T23:00:00Z`,
  end: late ? `${date}T09:00:00Z` : `${date}T07:00:00Z`,
  durationMin: 480,
  asleepMin: 480,
  nap: false,
  ...fields,
});
const nap = (date, asleepMin) => ({
  date, start: `${date}T13:00:00Z`, end: `${date}T14:00:00Z`, durationMin: 60, asleepMin, nap: true,
});
const back = (count, from = 0) => Array.from({ length: count }, (_, i) => addDays(DATE, -(from + i)));
const isFree = (date) => [0, 6].includes(weekday(date));
const usual = (date) => night(date, { late: isFree(date) });
// `free` weekend nights and `work` weekday nights within the last 28 days.
const mix = (free, work) => [
  ...back(28).filter(isFree).slice(0, free),
  ...back(28).filter((d) => !isFree(d)).slice(0, work),
].map(usual);

test('jetlag: gap between free and work mid-sleep', () => {
  assert.deepEqual(run(mix(3, 5)).jetlag,
    { minutes: 120, freeMid: 300, workMid: 180, freeNights: 3, workNights: 5 });
});
test('jetlag: a night ending Saturday is free by default; workDays order is irrelevant', () => {
  assert.equal(run([night('2026-11-28')]).jetlag.freeNights, 1);
  assert.equal(run(mix(3, 5), { workDays: [5, 3, 1, 4, 2] }).jetlag.minutes, 120);
});
test('jetlag: null below 3 free or 5 work nights, with counts set', () => {
  const none = { minutes: null, freeMid: null, workMid: null };
  assert.deepEqual(run(mix(2, 5)).jetlag, { ...none, freeNights: 2, workNights: 5 });
  assert.deepEqual(run(mix(3, 4)).jetlag, { ...none, freeNights: 3, workNights: 4 });
  assert.equal(run(mix(3, 5), { workDays: [] }).jetlag.minutes, null);
  assert.equal(run(mix(3, 5), { workDays: [0, 1, 2, 3, 4, 5, 6] }).jetlag.minutes, null);
});
test('jetlag: null without workDays', () => {
  assert.deepEqual(run(mix(3, 5), { workDays: undefined }).jetlag,
    { minutes: null, freeMid: null, workMid: null, freeNights: 0, workNights: 0 });
});
test('jetlag: mid-sleep uses the local clock', () => {
  assert.equal(run(mix(3, 5), { timeZone: 'Asia/Tokyo' }).jetlag.workMid, 720);
});
test('spread: null under 7 nights, 0 for identical nights', () => {
  assert.deepEqual(run(back(6).map((d) => night(d))).spread, { onsetSdMin: null, wakeSdMin: null, nights: 6 });
  assert.deepEqual(run(back(7).map((d) => night(d))).spread, { onsetSdMin: 0, wakeSdMin: 0, nights: 7 });
});
test('spread: whole minutes, onset and wake separately', () => {
  const sessions = back(7).map((d, i) => night(d, i ? {} : { end: `${d}T08:00:00Z` }));
  assert.deepEqual(run(sessions).spread, { onsetSdMin: 0, wakeSdMin: 23, nights: 7 });
});
test('debt: shortfalls add up and a long night does not repay', () => {
  const sessions = back(11).map((d, i) => night(d, { asleepMin: i ? 420 : 600 }));
  assert.deepEqual(run(sessions).debt, { minutes: 600, days: 11 });
});
test('debt: naps on a date count as sleep', () => {
  const sessions = back(10).map((d) => night(d, { asleepMin: 420 }));
  assert.equal(run([...sessions, nap(DATE, 40)]).debt.minutes, 560);
});
test('debt: null under 10 days with data or without a need', () => {
  const sessions = back(9).map((d) => night(d, { asleepMin: 420 }));
  assert.deepEqual(run(sessions).debt, { minutes: null, days: 9 });
  const unknown = night(addDays(DATE, -9), { asleepMin: null });
  assert.deepEqual(run([...sessions, unknown]).debt, { minutes: null, days: 9 });
  assert.equal(run(back(10).map((d) => night(d)), { needMin: null }).debt.minutes, null);
});
test('windows: 28 days for jetlag and spread, 14 for debt, nothing after the date', () => {
  const outside = [night(addDays(DATE, -28)), night(addDays(DATE, 1))];
  const timing = run(outside);
  assert.equal(timing.spread.nights, 0);
  assert.equal(timing.jetlag.freeNights + timing.jetlag.workNights, 0);
  assert.equal(run([night(addDays(DATE, -27))]).spread.nights, 1);
  assert.equal(run([night(addDays(DATE, -14)), night(addDays(DATE, 1))]).debt.days, 0);
  assert.equal(run([night(addDays(DATE, -13))]).debt.days, 1);
});
test('a null date means the latest session date', () => {
  const sessions = [night('2026-01-10'), night('2025-12-01')];
  const timing = run(sessions, { date: null });
  assert.equal(timing.spread.nights, 1);
  assert.equal(timing.debt.days, 1);
});
test('no sessions gives nulls', () => {
  const timing = run([], { date: null });
  assert.equal(timing.jetlag.minutes, null);
  assert.deepEqual(timing.spread, { onsetSdMin: null, wakeSdMin: null, nights: 0 });
  assert.deepEqual(timing.debt, { minutes: null, days: 0 });
});
test('a nap-only date counts in debt but is not a night', () => {
  const timing = run([nap(DATE, 50)]);
  assert.equal(timing.spread.nights, 0);
  assert.equal(timing.debt.days, 1);
});
test('only the main sleep of a date sets its times', () => {
  const sessions = back(7).map((d) => night(d, { main: true }));
  const other = night(DATE, { late: true, durationMin: 600 });
  assert.deepEqual(run([...sessions, other]).spread, { onsetSdMin: 0, wakeSdMin: 0, nights: 7 });
});
test('a night without a start or end is not timed', () => {
  assert.equal(run([night(DATE, { start: null })]).spread.nights, 0);
  assert.equal(run([night(DATE, { end: undefined })]).spread.nights, 0);
});
test('bedtimes either side of midnight average to midnight', () => {
  // Four nights from 23:30 and four from 00:30, each to 07:00.
  const sessions = back(8).map((d, i) => night(d, { start: i % 2 ? `${d}T00:30:00Z` : `${addDays(d, -1)}T23:30:00Z` }));
  assert.equal(run(sessions).spread.onsetSdMin, 32);
  // Mid-sleep 23:30 on free nights and 00:30 on work nights: an hour apart, not 23.
  const around = (d) => night(d, isFree(d)
    ? { start: `${addDays(d, -1)}T19:30:00Z`, end: `${d}T03:30:00Z` }
    : { start: `${addDays(d, -1)}T20:30:00Z`, end: `${d}T04:30:00Z` });
  const gap = run(back(14).map(around)).jetlag;
  assert.deepEqual([gap.freeMid, gap.workMid, gap.minutes], [1410, 30, 60]);
});
