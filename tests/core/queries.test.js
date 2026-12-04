const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DataStore } = require('../../src/store/db');
const q = require('../../src/core/queries');

function open(t) {
  const store = new DataStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-q-')) }).init();
  t.after(() => store.close());
  return store;
}
const hr = (minute, avg) => ({ minute, avg, min: avg - 1, max: avg + 1, n: 2 });
const session = (start, end, extra = {}) => ({
  start, end, durationMin: (Date.parse(end) - Date.parse(start)) / 60000, asleepMin: 400,
  stages: { DEEP: 100, LIGHT: 300 }, stageTimeline: [], nap: false, main: true, ...extra,
});

test('every view is empty, not broken, with no data', (t) => {
  const store = open(t);
  const day = q.dayView(store, { date: '2026-06-01', timeZone: 'UTC' });
  assert.deepEqual([day.hr, day.steps, day.spo2, day.histogram, day.wear, day.wearMinutes], [[], [], [], [], [], 0]);
  assert.deepEqual(q.sleepView(store, { days: 30, timeZone: 'UTC' }), {
    timeline: [],
    nights: [],
    averages: { nights: 0, durationMin: null, asleepMin: null, efficiency: null, stages: {} },
    regularity: { days: [], sri: null }, spo2Night: [], skinTemp: [], respSleep: [], hrvNight: [],
    timing: {
      jetlag: { minutes: null, freeMid: null, workMid: null, freeNights: 0, workNights: 0 },
      spread: { onsetSdMin: null, wakeSdMin: null, nights: 0 },
      debt: { minutes: null, days: 0 },
      workDays: [1, 2, 3, 4, 5],
      end: null,
    },
  });
  assert.deepEqual(q.heatmapView(store, { days: 30, timeZone: 'UTC' }), { days: [] });
  assert.deepEqual(q.bodyView(store, { days: 30, timeZone: 'UTC' }), { weight: [], height: null, bmi: [], bodyFat: [] });
  assert.deepEqual(q.workoutsView(store, { limit: 50, offset: 0 }), { total: 0, workouts: [] });
  assert.deepEqual(q.heartRhythmView(store), { ecg: [], irn: [] });
  assert.equal(q.ecgView(store, 'x'), null);
  assert.deepEqual(q.trainingView(store, { days: 30, timeZone: 'UTC' }), []);
});

test('day: samples of the local day, 5 bpm histogram and wear segments', (t) => {
  const store = open(t);
  // Europe/Dublin in June is UTC+1: the local day starts 23:00Z the day before.
  store.upsertHrMinutes([
    hr('2026-05-31T22:59Z', 200), hr('2026-05-31T23:00Z', 60), hr('2026-05-31T23:05Z', 64.9),
    hr('2026-05-31T23:11Z', 65), hr('2026-06-01T23:00Z', 200),
  ]);
  store.upsertStepMinutes([{ minute: '2026-06-01T10:00Z', steps: 12 }]);
  store.upsertSpo2([{ ts: '2026-06-01T02:00:00Z', value: 96 }]);
  const day = q.dayView(store, { date: '2026-06-01', timeZone: 'Europe/Dublin' });
  assert.equal(day.date, '2026-06-01');
  assert.equal(day.timeZone, 'Europe/Dublin');
  assert.equal(day.start, '2026-05-31T23:00:00.000Z');
  assert.equal(day.end, '2026-06-01T23:00:00.000Z');
  assert.deepEqual(day.hr[0], { minute: '2026-05-31T23:00Z', avg: 60, min: 59, max: 61 });
  assert.equal(day.hr.length, 3);
  assert.deepEqual(day.steps, [{ minute: '2026-06-01T10:00Z', steps: 12 }]);
  assert.deepEqual(day.spo2, [{ ts: '2026-06-01T02:00:00Z', value: 96 }]);
  assert.deepEqual(day.histogram, [{ bpm: 60, minutes: 2 }, { bpm: 65, minutes: 1 }]);
  // 5 minutes apart is still worn; 6 is a gap.
  assert.deepEqual(day.wear, [
    { from: '2026-05-31T23:00:00.000Z', to: '2026-05-31T23:06:00.000Z' },
    { from: '2026-05-31T23:11:00.000Z', to: '2026-05-31T23:12:00.000Z' },
  ]);
  assert.equal(day.wearMinutes, 7);
});

test('sleep: nights with naps, averages, regularity, SpO2 and skin temperature', (t) => {
  const store = open(t);
  store.upsertSleepSessions([
    session('2026-06-01T00:00:00Z', '2026-06-01T08:00:00Z'),
    session('2026-06-01T14:00:00Z', '2026-06-01T15:00:00Z', { nap: true, main: false, asleepMin: 50, stages: {} }),
    session('2026-06-02T01:00:00Z', '2026-06-02T07:00:00Z', { asleepMin: 300, stages: { DEEP: 60 } }),
    session('2026-06-03T13:00:00Z', '2026-06-03T14:00:00Z', { nap: true, main: false }),
  ], 'UTC');
  store.upsertSpo2([
    { ts: '2026-06-01T03:00:00Z', value: 90 }, { ts: '2026-06-02T03:00:00Z', value: 95 },
    { ts: '2026-06-02T12:00:00Z', value: 99 },
  ]);
  store.upsertDailyMetric('2026-06-02', { skinTempC: 33.5, skinTempBaselineC: 33.1 });
  const view = q.sleepView(store, { days: 30, timeZone: 'UTC' });
  assert.deepEqual(view.nights[0], {
    date: '2026-06-01', start: '2026-06-01T00:00:00Z', end: '2026-06-01T08:00:00Z', durationMin: 480,
    asleepMin: 400, efficiency: 83, stages: { DEEP: 100, LIGHT: 300 }, toSleepMin: null, afterWakeMin: null,
    naps: [{ start: '2026-06-01T14:00:00Z', end: '2026-06-01T15:00:00Z', durationMin: 60, asleepMin: 50 }],
  });
  assert.equal(view.nights.length, 3);
  assert.equal(view.nights[2].start, null);
  assert.equal(view.nights[2].naps.length, 1);
  assert.deepEqual(view.averages, {
    nights: 2, durationMin: 420, asleepMin: 350, efficiency: 83, stages: { DEEP: 80, LIGHT: 150 },
  });
  // The window of a date ends at its noon, so it begins at the previous noon.
  assert.deepEqual(view.regularity.days[0], { date: '2026-06-01', hasData: true, asleep: [[720, 1200]] });
  assert.deepEqual(view.regularity.days.map((d) => d.date), ['2026-06-01', '2026-06-02', '2026-06-03']);
  assert.equal(view.regularity.days[2].hasData, false);
  assert.deepEqual(view.regularity.days[2].asleep, []);
  assert.equal(view.regularity.sri, null);
  assert.deepEqual(view.spo2Night, [{ ts: '2026-06-02T03:00:00Z', value: 95 }]);
  assert.deepEqual(view.skinTemp, [{ date: '2026-06-02', value: 33.5, baseline: 33.1 }]);
  assert.deepEqual(q.sleepView(store, { days: 1, timeZone: 'UTC' }).nights.map((n) => n.date), ['2026-06-03']);
});

test('sleep: regularity covers at most 28 days and gives an SRI', (t) => {
  const store = open(t);
  const nights = [];
  for (let d = 1; d <= 30; d++) {
    const day = `2026-06-${String(d).padStart(2, '0')}`;
    nights.push(session(`${day}T00:00:00Z`, `${day}T08:00:00Z`));
  }
  store.upsertSleepSessions(nights, 'UTC');
  const { regularity } = q.sleepView(store, { days: 36500, timeZone: 'UTC' });
  assert.equal(regularity.days.length, 28);
  assert.equal(regularity.sri, 100);
});

test('heatmap: local hours, null without samples, DST', (t) => {
  const store = open(t);
  // Clocks go forward 01:00 -> 02:00 on 2026-03-29 in Dublin.
  store.upsertStepMinutes([
    { minute: '2026-03-28T10:00Z', steps: 0 }, { minute: '2026-03-29T00:30Z', steps: 5 },
    { minute: '2026-03-29T01:00Z', steps: 7 }, { minute: '2026-03-29T01:01Z', steps: 3 },
  ]);
  const { days } = q.heatmapView(store, { days: 30, timeZone: 'Europe/Dublin' });
  assert.deepEqual(days.map((d) => d.date), ['2026-03-28', '2026-03-29']);
  assert.equal(days[0].hours.length, 24);
  assert.equal(days[0].hours[10], 0);
  assert.equal(days[0].hours[11], null);
  assert.deepEqual(days[1].hours.slice(0, 3), [5, null, 10]);
});

test('body: one weight per local day and BMI from the latest height', (t) => {
  const store = open(t);
  store.upsertBody([
    { ts: '2020-01-01T10:00:00Z', heightCm: 200 }, { ts: '2026-06-01T08:00:00Z', weightKg: 82 },
    { ts: '2026-06-01T20:00:00Z', weightKg: 81 },
  ]);
  assert.deepEqual(q.bodyView(store, { days: 30, timeZone: 'UTC' }), {
    weight: [{ date: '2026-06-01', kg: 81 }], height: 200, bmi: [{ date: '2026-06-01', value: 20.3 }], bodyFat: [],
  });
});

test('workouts are paged newest first', (t) => {
  const store = open(t);
  store.upsertWorkouts([{ id: 'a', start: '2026-06-01T00:00:00Z' }, { id: 'b', start: '2026-06-02T00:00:00Z' }]);
  const page = q.workoutsView(store, { limit: 1, offset: 1 });
  assert.equal(page.total, 2);
  assert.deepEqual(page.workouts.map((w) => w.id), ['a']);
});

test('heart rhythm lists carry no waveform; one record does', (t) => {
  const store = open(t);
  store.upsertEcg([{ id: 'u/1', start: '2026-06-01T00:00:00Z', avgHr: 70, result: 'SINUS_RHYTHM', samplingHz: 250, scaling: 10, waveform: new Array(7500).fill(1) }]);
  store.upsertIrn([{ id: 'i', start: '2026-06-01T00:00:00Z', end: null, windows: [] }]);
  const meta = { id: 'u/1', start: '2026-06-01T00:00:00Z', avgHr: 70, result: 'SINUS_RHYTHM', samplingHz: 250, scaling: 10, seconds: 30 };
  assert.deepEqual(q.heartRhythmView(store), { ecg: [meta], irn: [{ id: 'i', start: '2026-06-01T00:00:00Z', end: null, windows: [] }] });
  const one = q.ecgView(store, 'u/1');
  assert.equal(one.waveform.length, 7500);
  assert.equal(one.seconds, 30);
});

test('training: calendar days, EWMA over the whole history, zones', (t) => {
  const store = open(t);
  store.saveScores('2026-06-01', { load: 8, trimp: 40, vo2: 45, fitnessAge: 30 });
  store.saveScores('2026-06-03', { load: 16, trimp: 90 });
  store.upsertDailyMetric('2026-06-03', { azmFat: 10, azmCardio: 4, azmPeak: 0 });
  const rows = q.trainingView(store, { days: 36500, timeZone: 'UTC' });
  assert.deepEqual(rows.map((r) => r.date), ['2026-06-01', '2026-06-02', '2026-06-03']);
  assert.deepEqual(rows[0], {
    date: '2026-06-01', load: 8, trimp: 40, load7: 8, load28: 8,
    zones: { fat: null, cardio: null, peak: null }, vo2: 45, fitnessAge: 30, vo2Device: null,
    zoneMin: null, hrZones: null,
  });
  assert.equal(rows[1].load7, null);
  assert.equal(rows[2].load7, 10);
  assert.equal(rows[2].load28, 8.6);
  assert.deepEqual(rows[2].zones, { fat: 10, cardio: 4, peak: 0 });
  // A shorter range does not restart the averages.
  assert.equal(q.trainingView(store, { days: 1, timeZone: 'UTC' })[0].load7, 10);
});

test('notice: recent atrial fibrillation result or notification only', (t) => {
  const store = open(t);
  const now = new Date('2026-06-20T00:00:00Z');
  assert.equal(q.rhythmNotice(store, now), null);
  store.upsertEcg([
    { id: 'old', start: '2026-06-01T00:00:00Z', result: 'ATRIAL_FIBRILLATION' },
    { id: 'fine', start: '2026-06-19T00:00:00Z', result: 'SINUS_RHYTHM' },
  ]);
  assert.equal(q.rhythmNotice(store, now), null);
  store.upsertIrn([{ id: 'n', start: '2026-06-10T00:00:00Z' }]);
  assert.deepEqual(q.rhythmNotice(store, now), { type: 'irn', id: 'n', start: '2026-06-10T00:00:00Z', result: null });
  store.upsertEcg([{ id: 'af', start: '2026-06-18T00:00:00Z', result: 'ATRIAL_FIBRILLATION' }]);
  assert.deepEqual(q.rhythmNotice(store, now), { type: 'ecg', id: 'af', start: '2026-06-18T00:00:00Z', result: 'ATRIAL_FIBRILLATION' });
});

test('lists and the notice do not load waveforms', (t) => {
  const store = open(t);
  store.upsertEcg([
    { id: 'a', start: '2026-06-18T00:00:00Z', avgHr: 80, result: 'ATRIAL_FIBRILLATION', samplingHz: 2, scaling: 1, waveform: [1, 2, 3] },
    { id: 'b', start: '2026-06-01T00:00:00Z', avgHr: null, result: null, samplingHz: null, scaling: null, waveform: [] },
  ]);
  store.getEcg = () => { throw new Error('loaded waveforms'); };
  assert.deepEqual(q.heartRhythmView(store).ecg, [
    { id: 'a', start: '2026-06-18T00:00:00Z', avgHr: 80, result: 'ATRIAL_FIBRILLATION', samplingHz: 2, scaling: 1, seconds: 1.5 },
    { id: 'b', start: '2026-06-01T00:00:00Z', avgHr: null, result: null, samplingHz: null, scaling: null, seconds: null },
  ]);
  assert.equal(q.rhythmNotice(store, new Date('2026-06-20T00:00:00Z')).id, 'a');
});

test('sleep view carries the real timeline of the latest main night, not of a later nap', (t) => {
  const store = open(t);
  const timeline = [{ type: 'DEEP', start: '2026-05-31T23:00:00Z', end: '2026-06-01T00:00:00Z', minutes: 60 }];
  store.upsertSleepSessions([
    { start: '2026-05-31T23:00:00Z', end: '2026-06-01T06:00:00Z', durationMin: 420, asleepMin: 400, stageTimeline: timeline, nap: false },
    { start: '2026-06-02T13:00:00Z', end: '2026-06-02T13:30:00Z', durationMin: 30, asleepMin: 25, nap: true },
  ], 'UTC');
  assert.deepEqual(q.sleepView(store, { days: 30, timeZone: 'UTC' }).timeline, timeline);
  store.reset();
  assert.deepEqual(q.sleepView(store, { days: 30, timeZone: 'UTC' }).timeline, []);
});

test('sleep nights give the main sleep minutes to fall asleep and after waking', (t) => {
  const store = open(t);
  store.upsertSleepSessions([
    session('2026-06-01T00:00:00Z', '2026-06-01T08:00:00Z', { toSleepMin: 12, afterWakeMin: 0 }),
    session('2026-06-01T14:00:00Z', '2026-06-01T15:00:00Z', { nap: true, main: false, toSleepMin: 3, afterWakeMin: 4 }),
    // Stored before these were read.
    session('2026-06-02T00:00:00Z', '2026-06-02T08:00:00Z'),
    session('2026-06-03T14:00:00Z', '2026-06-03T15:00:00Z', { nap: true, main: false, toSleepMin: 3, afterWakeMin: 4 }),
  ], 'UTC');
  const { nights } = q.sleepView(store, { days: 30, timeZone: 'UTC' });
  assert.deepEqual(nights.map((n) => [n.toSleepMin, n.afterWakeMin]), [[12, 0], [null, null], [null, null]]);
});

test('body: body fat comes from the daily records within the range, oldest first', (t) => {
  const store = open(t);
  store.upsertDailyMetric('2026-06-10', { bodyFatPct: 21.5 });
  store.upsertDailyMetric('2026-05-01', { bodyFatPct: 25 }); // before the range
  store.upsertDailyMetric('2026-06-05', { bodyFatPct: 22 });
  store.upsertDailyMetric('2026-06-08', { steps: 100 }); // no body fat: no row
  const view = q.bodyView(store, { days: 30, timeZone: 'UTC' });
  assert.deepEqual(view.bodyFat, [{ date: '2026-06-05', pct: 22 }, { date: '2026-06-10', pct: 21.5 }]);
  assert.deepEqual(view.weight, []);
});

test('training rows carry the Google VO2 max, null where there is none', (t) => {
  const store = open(t);
  store.upsertDailyMetric('2026-06-01', { vo2MaxDevice: 43.5 });
  store.upsertDailyMetric('2026-06-02', { steps: 100 });
  const rows = q.trainingView(store, { days: 30, timeZone: 'UTC' });
  assert.deepEqual(rows.map((r) => r.vo2Device), [43.5, null]);
});

test('latestDate stops at an earlier date, and only at an earlier one', (t) => {
  const store = open(t);
  assert.equal(q.latestDate(store, 'UTC', '2026-06-01'), null);
  store.upsertDailyMetric('2026-06-05', { steps: 1 });
  assert.equal(q.latestDate(store, 'UTC'), '2026-06-05');
  assert.equal(q.latestDate(store, 'UTC', null), '2026-06-05');
  assert.equal(q.latestDate(store, 'UTC', '2026-06-01'), '2026-06-01');
  assert.equal(q.latestDate(store, 'UTC', '2026-06-05'), '2026-06-05');
  assert.equal(q.latestDate(store, 'UTC', '2026-07-01'), '2026-06-05');
});

test('body: a later height and weighing do not reach a past day, by local date', (t) => {
  const store = open(t);
  // Pacific/Auckland is UTC+12 in June.
  store.upsertBody([
    { ts: '2026-06-01T11:59:00Z', weightKg: 80, heightCm: 180 },
    { ts: '2026-06-01T12:00:00Z', weightKg: 90, heightCm: 200 },
  ]);
  const view = q.bodyView(store, { days: 30, timeZone: 'Pacific/Auckland', date: '2026-06-01' });
  assert.deepEqual(view.weight, [{ date: '2026-06-01', kg: 80 }]);
  assert.equal(view.height, 180);
});

test('training: a past day averages only the history up to it', (t) => {
  const store = open(t);
  store.saveScores('2026-06-01', { load: 8 });
  store.saveScores('2026-06-03', { load: 16 });
  const rows = q.trainingView(store, { days: 36500, timeZone: 'UTC', date: '2026-06-02' });
  assert.deepEqual(rows.map((r) => [r.date, r.load7]), [['2026-06-01', 8], ['2026-06-02', null]]);
});

test('workouts: the day ends at local midnight, across DST and fractions', (t) => {
  const store = open(t);
  // Clocks go forward on 2026-03-29 in Dublin: that day ends at 23:00Z.
  store.upsertWorkouts([
    { id: 'a', start: '2026-03-29T22:59:59.999Z' }, { id: 'b', start: '2026-03-29T23:00:00Z' },
    { id: 'c', start: '2026-03-29T23:00:00.500Z' }, { id: 'none' },
  ]);
  const view = q.workoutsView(store, { limit: 50, offset: 0, timeZone: 'Europe/Dublin', date: '2026-03-29' });
  assert.deepEqual([view.total, view.workouts.map((w) => w.id)], [1, ['a']]);
  assert.equal(q.workoutsView(store, { limit: 50, offset: 0 }).total, 4);
});

const rates = (full) => ({ full, deep: full - 1, light: full, rem: null });

test('sleep: breathing rate by stage and the HRV samples of the latest main sleep', (t) => {
  const store = open(t);
  store.upsertSleepSessions([
    session('2026-06-01T00:00:00Z', '2026-06-01T08:00:00Z'),
    session('2026-06-02T00:00:00Z', '2026-06-02T08:00:00Z'),
    session('2026-06-02T14:00:00Z', '2026-06-02T15:00:00Z', { nap: true, main: false }),
  ], 'UTC');
  store.upsertDailyMetric('2026-06-01', { respSleep: rates(14) });
  store.upsertDailyMetric('2026-06-02', { respSleep: rates(15) });
  store.upsertDailyMetric('2026-06-03', { steps: 1 });
  store.upsertHrvSamples([
    { ts: '2026-06-01T03:00:00Z', rmssd: 40, sdnn: 50 }, { ts: '2026-06-02T03:00:00Z', rmssd: 45, sdnn: null },
    { ts: '2026-06-02T08:00:00Z', rmssd: 99 }, { ts: '2026-06-02T14:30:00Z', rmssd: 98 },
  ]);
  const view = q.sleepView(store, { days: 30, timeZone: 'UTC' });
  assert.deepEqual(view.respSleep, [{ date: '2026-06-01', ...rates(14) }, { date: '2026-06-02', ...rates(15) }]);
  assert.deepEqual(view.hrvNight, [{ ts: '2026-06-02T03:00:00Z', rmssd: 45, sdnn: null }]);
  const past = q.sleepView(store, { days: 30, timeZone: 'UTC', date: '2026-06-01' });
  assert.deepEqual(past.respSleep.map((r) => r.date), ['2026-06-01']);
  assert.deepEqual(past.hrvNight, [{ ts: '2026-06-01T03:00:00Z', rmssd: 40, sdnn: 50 }]);
});

test('training rows carry the zone minutes and bounds, up to the chosen date', (t) => {
  const store = open(t);
  const zoneMin = { light: 30, moderate: 5, vigorous: null, peak: 0 };
  const hrZones = { light: { min: 90, max: 110 }, peak: { min: 160, max: null } };
  store.upsertDailyMetric('2026-06-01', { zoneMin, hrZones });
  store.upsertDailyMetric('2026-06-02', { steps: 1 });
  const rows = q.trainingView(store, { days: 30, timeZone: 'UTC' });
  assert.deepEqual(rows.map((r) => [r.zoneMin, r.hrZones]), [[zoneMin, hrZones], [null, null]]);
  store.upsertDailyMetric('2026-06-03', { zoneMin });
  assert.deepEqual(q.trainingView(store, { days: 30, timeZone: 'UTC', date: '2026-06-02' }).map((r) => r.date),
    ['2026-06-01', '2026-06-02']);
});

test('sleep: timing ignores the range, follows the date and uses the settings', (t) => {
  const store = open(t);
  // 2026-06-01 to 06-20, each night 00:00 to 07:00 on the date it ends.
  const dates = Array.from({ length: 20 }, (_, i) => `2026-06-${String(i + 1).padStart(2, '0')}`);
  store.upsertSleepSessions(dates.map((d) => session(`${d}T00:00:00Z`, `${d}T07:00:00Z`)), 'UTC');
  const timing = (extra) => q.sleepView(store, { days: 30, timeZone: 'UTC', ...extra }).timing;
  const all = timing();
  assert.deepEqual(timing({ days: 7 }), all);
  assert.equal(all.spread.nights, 20);
  assert.equal(all.end, '2026-06-20');
  assert.deepEqual([all.jetlag.freeNights, all.jetlag.workNights, all.jetlag.minutes], [5, 15, 0]);
  assert.deepEqual(all.debt, { minutes: 14 * 80, days: 14 });
  const past = timing({ date: '2026-06-08' });
  assert.deepEqual([past.spread.nights, past.debt.days], [8, 8]);
  store.updateSettings({ workDays: [], sleepNeedBaseMinutes: 420 });
  const changed = timing();
  assert.deepEqual([changed.workDays, changed.jetlag.workNights, changed.debt.minutes], [[], 0, 14 * 20]);
});
