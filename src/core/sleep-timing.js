// sleep-timing.js — social jetlag, bedtime and wake spread, and sleep debt.
const { clockMinutes, circularMean, circularSd, clockGap, weekday } = require('./clock');
const { addDays } = require('./baselines');
const { mainSleep } = require('../sync/sync');

const TIMING_DAYS = 28;
const DEBT_DAYS = 14;
const MIN_FREE = 3;
const MIN_WORK = 5;
const MIN_SPREAD = 7;
const MIN_DEBT_DAYS = 10;

const rounded = (v) => (v === null ? null : Math.round(v));

// The sessions of the `days` dates ending on `date`, as [date, sessions] pairs.
function datesWithin(sessions, date, days) {
  const from = addDays(date, 1 - days);
  const byDate = new Map();
  for (const s of sessions) {
    if (s.date < from || s.date > date) continue;
    if (!byDate.has(s.date)) byDate.set(s.date, []);
    byDate.get(s.date).push(s);
  }
  return [...byDate];
}

// The timed main sleep of each date; naps are not bedtimes.
const nightsOf = (dates) => dates.flatMap(([date, list]) => {
  const s = mainSleep(list);
  const start = Date.parse(s.start);
  const end = Date.parse(s.end);
  return s.nap || !Number.isFinite(start) || !Number.isFinite(end) ? [] : [{ date, start, end }];
});

function socialJetlag(nights, workDays, timeZone) {
  const free = [];
  const work = [];
  for (const { date, start, end } of workDays ? nights : []) {
    (workDays.includes(weekday(date)) ? work : free).push(clockMinutes((start + end) / 2, timeZone));
  }
  const enough = free.length >= MIN_FREE && work.length >= MIN_WORK;
  const freeMid = enough ? circularMean(free) : null;
  const workMid = enough ? circularMean(work) : null;
  return {
    minutes: freeMid === null || workMid === null ? null : clockGap(freeMid, workMid),
    freeMid,
    workMid,
    freeNights: free.length,
    workNights: work.length,
  };
}

function spreadOf(nights, timeZone) {
  const sd = (key) => (nights.length < MIN_SPREAD ? null
    : rounded(circularSd(nights.map((n) => clockMinutes(n[key], timeZone)))));
  return { onsetSdMin: sd('start'), wakeSdMin: sd('end'), nights: nights.length };
}

// Each date's shortfall against the need; a longer sleep does not repay it.
function debtOf(dates, needMin) {
  const totals = dates.map(([, list]) => list.map((s) => s.asleepMin).filter((v) => Number.isFinite(v)))
    .filter((values) => values.length)
    .map((values) => values.reduce((sum, v) => sum + v, 0));
  const known = Number.isFinite(needMin) && totals.length >= MIN_DEBT_DAYS;
  return {
    minutes: known ? Math.round(totals.reduce((sum, t) => sum + Math.max(0, needMin - t), 0)) : null,
    days: totals.length,
  };
}

// `date` null means the latest date with a session.
function sleepTiming(sessions, { date, workDays, needMin, timeZone }) {
  const day = date || sessions.reduce((latest, s) => (s.date > latest ? s.date : latest), '');
  const nights = day ? nightsOf(datesWithin(sessions, day, TIMING_DAYS)) : [];
  return {
    jetlag: socialJetlag(nights, workDays, timeZone),
    spread: spreadOf(nights, timeZone),
    debt: debtOf(day ? datesWithin(sessions, day, DEBT_DAYS) : [], needMin),
  };
}

module.exports = { sleepTiming };
