const { test } = require('node:test');
const assert = require('node:assert');
const UI = require('../../public/charts');

test('durations, numbers and missing values', () => {
  assert.equal(UI.fmtDuration(null), '—');
  assert.equal(UI.fmtDuration(45), '45m');
  assert.equal(UI.fmtDuration(425), '7h 5m');
  assert.equal(UI.fmtDuration(125.6), '2h 6m');
  assert.equal(UI.fmtNum(null), '—');
  assert.equal(UI.fmtNum(12.34), '12.3');
  assert.equal(UI.fmtNum(150.4), '150');
});

test('relative time', () => {
  const now = Date.parse('2026-06-10T12:00:00Z');
  assert.equal(UI.relativeTime(null, now), 'never');
  assert.equal(UI.relativeTime('2026-06-10T11:59:40Z', now), 'just now');
  assert.equal(UI.relativeTime('2026-06-10T11:50:00Z', now), '10 min ago');
  assert.equal(UI.relativeTime('2026-06-08T12:00:00Z', now), '2 days ago');
});

test('axis ticks are round numbers covering the data', () => {
  assert.deepEqual(UI.niceTicks(0, 100, 4), [0, 25, 50, 75, 100]);
  assert.deepEqual(UI.niceTicks(52, 68, 4), [50, 55, 60, 65, 70]);
  const flat = UI.niceTicks(5, 5, 4);
  assert.ok(flat[0] < 5 && flat.at(-1) > 5);
  const small = UI.niceTicks(0.1, 0.4, 3);
  assert.ok(small[0] <= 0.1 && small.at(-1) >= 0.4);
});

test('series are laid on every calendar date, gaps as null', () => {
  assert.deepEqual(UI.datesBetween('2026-02-27', '2026-03-01'), ['2026-02-27', '2026-02-28', '2026-03-01']);
  assert.deepEqual(UI.calendarSeries([{ date: '2026-06-03', v: 3 }, { date: '2026-06-01', v: 1 }], (r) => r.v),
    [{ date: '2026-06-01', value: 1 }, { date: '2026-06-02', value: null }, { date: '2026-06-03', value: 3 }]);
  assert.deepEqual(UI.calendarSeries([], (r) => r.v), []);
});

test('x labels are spread evenly and include both ends', () => {
  assert.deepEqual(UI.labelIndexes(0, 4), []);
  assert.deepEqual(UI.labelIndexes(1, 4), [0]);
  assert.deepEqual(UI.labelIndexes(3, 4), [0, 1, 2]);
  assert.deepEqual(UI.labelIndexes(31, 4), [0, 10, 20, 30]);
});

test('line runs break at missing values', () => {
  assert.deepEqual(UI.runs([1, 2, null, 4]), [[0, 1], [3]]);
  assert.deepEqual(UI.runs([null]), []);
});

test('sleep timeline: only reported segments', () => {
  const s = {
    start: '2026-06-01T22:00:00Z', end: '2026-06-02T00:00:00Z', durationMin: 120,
    stageTimeline: [
      { type: 'DEEP', start: '2026-06-01T23:00:00Z', end: '2026-06-02T00:30:00Z', minutes: 90 },
      { type: 'LIGHT', start: '2026-06-01T22:00:00Z', end: '2026-06-01T23:00:00Z', minutes: 60 },
    ],
  };
  assert.deepEqual(UI.sleepSegments(s),
    [{ type: 'LIGHT', startMin: 0, endMin: 60 }, { type: 'DEEP', startMin: 60, endMin: 120 }]);
  // No reported segments: nothing is invented from the totals.
  assert.deepEqual(UI.sleepSegments({ durationMin: 100, stages: { LIGHT: 60, DEEP: 40 } }), []);
  assert.deepEqual(UI.sleepSegments({}), []);
});

test('the URL hash picks a known tab, else Home', () => {
  assert.deepEqual(UI.TABS.map((t) => t.label),
    ['Home', 'Sleep', 'Heart rhythm', 'Recovery', 'Training', 'Activity', 'Day', 'Body', 'Trends', 'Info']);
  assert.equal(UI.tabFromHash('#sleep'), 'sleep');
  assert.equal(UI.tabFromHash('#rhythm'), 'rhythm');
  assert.equal(UI.tabFromHash(''), 'home');
  assert.equal(UI.tabFromHash('#constructor'), 'home');
});

test('tabs register by a known id only', () => {
  const def = { render() {} };
  UI.registerTab('home', def);
  assert.equal(UI.getTab('home'), def);
  assert.equal(UI.getTab('body'), undefined);
  assert.throws(() => UI.registerTab('nope', def), /Unknown tab/);
});

test('header texts: backfill, tracker, heart rhythm notice', () => {
  assert.equal(UI.backfillText(null), null);
  assert.equal(UI.backfillText({ done: true }), null);
  assert.match(UI.backfillText({ done: false, running: true, oldest: '2026-03-01', target: '2026-01-01' }),
    /^Fetching history: back to .+, aiming for .+/);
  assert.match(UI.backfillText({ done: false, running: false, oldest: null, target: '2026-01-01', error: 'x' }),
    /^History fetch paused: .*x/);
  assert.equal(UI.trackerText(null), null);
  const now = Date.parse('2026-06-10T12:00:00Z');
  assert.equal(UI.trackerText({ name: 'Charge 6', batteryLevel: 80, lastSyncTime: '2026-06-10T10:00:00Z' }, now),
    'Charge 6 · battery 80% · synced with phone 2 hours ago');
  assert.equal(UI.trackerText({ name: null, batteryLevel: null, batteryStatus: 'LOW' }, now), 'Tracker · battery low');
  assert.equal(UI.noticeText(null), null);
  assert.match(UI.noticeText({ type: 'ecg', start: '2026-06-01T10:00:00Z', result: 'ATRIAL_FIBRILLATION' }),
    /ECG on .+ reported by the device as: atrial fibrillation/);
  assert.match(UI.noticeText({ type: 'irn', start: '2026-06-01T10:00:00Z' }), /irregular rhythm notification on/);
});

test('workout paging', () => {
  assert.deepEqual(UI.pageInfo(0, 10, 0), { offset: 0, from: 0, to: 0, prev: false, next: false });
  assert.deepEqual(UI.pageInfo(25, 10, 10), { offset: 10, from: 11, to: 20, prev: true, next: true });
  assert.deepEqual(UI.pageInfo(25, 10, 50), { offset: 20, from: 21, to: 25, prev: true, next: false });
});

test('small steps are ones that labels with one decimal show exactly', () => {
  assert.deepEqual(UI.niceTicks(15, 16, 4), [15, 15.5, 16]);
});

test('tick labels have the precision of the tick step', () => {
  assert.deepEqual(UI.tickLabels([33.4, 33.45, 33.5]), ['33.40', '33.45', '33.50']);
  assert.deepEqual(UI.tickLabels([99.8, 99.9, 100, 100.1]), ['99.8', '99.9', '100.0', '100.1']);
  assert.deepEqual(UI.tickLabels([0, 25, 50]), ['0', '25', '50']);
});

test('backfill redraws only when it finishes or the range shown gains data', () => {
  const at = (oldest, done = false) => ({ done, oldest });
  const today = '2026-06-30';
  assert.equal(UI.backfillMark(at('2026-05-01'), '30', today), UI.backfillMark(at('2026-04-01'), '30', today));
  assert.notEqual(UI.backfillMark(at('2026-06-20'), '30', today), UI.backfillMark(at('2026-06-19'), '30', today));
  assert.notEqual(UI.backfillMark(at('2026-05-01'), '30', today), UI.backfillMark(at('2026-05-01', true), '30', today));
  assert.notEqual(UI.backfillMark(at('2020-02-01'), 'all', today), UI.backfillMark(at('2020-01-01'), 'all', today));
  assert.equal(UI.backfillMark(undefined, '30', today), UI.backfillMark(null, '30', today));
});

test('too many days for the width are averaged into groups', () => {
  assert.deepEqual(UI.binBars(['a', 'b'], [[1, 2]], 5), { size: 1, x: ['a', 'b'], values: [[1, 2]] });
  assert.deepEqual(UI.binBars(['a', 'b', 'c', 'd', 'e'], [[2, 4, null, null, 0], [1, null, null, null, 0]], 3),
    { size: 2, x: ['a', 'c', 'e'], values: [[3, null, 0], [1, null, 0]] });
});

test('lines break across long gaps in time', () => {
  assert.deepEqual(UI.runs([1, 2, 3, 4], [0, 5, 100, 105], 15), [[0, 1], [2, 3]]);
});

test('only the newest of overlapping requests is current', () => {
  const next = UI.latestOnly();
  const first = next();
  assert.equal(first(), true);
  const second = next();
  assert.equal(first(), false);
  assert.equal(second(), true);
});

test('a hash names a tab and optionally a section of it', () => {
  assert.equal(UI.tabFromHash('#info/load'), 'info');
  assert.equal(UI.sectionFromHash('#info/load'), 'load');
  assert.equal(UI.sectionFromHash('#info/ref-3'), 'ref-3');
  assert.equal(UI.sectionFromHash('#info'), null);
  assert.equal(UI.sectionFromHash('#nope/load'), null);
});

test('the waveform in millivolts is the samples over the scaling factor', () => {
  assert.deepEqual(UI.millivolts([0, 500, -250], 1000), [0, 0.5, -0.25]);
  assert.equal(UI.millivolts([1], null), null);
  assert.equal(UI.millivolts([1], 0), null);
});

test('steps are summed per hour of the day; an hour without samples is null', () => {
  const bins = UI.hourBins([
    { minute: '2026-06-01T00:10Z', steps: 5 }, { minute: '2026-06-01T00:50Z', steps: 7 },
    { minute: '2026-06-01T02:00Z', steps: 0 },
  ], '2026-06-01T00:00:00.000Z', '2026-06-01T23:00:00.000Z');
  assert.equal(bins.length, 23); // a DST day
  assert.deepEqual(bins.slice(0, 3).map((b) => b.steps), [12, null, 0]);
  assert.equal(bins[1].at, Date.parse('2026-06-01T01:00:00Z'));
});

test('active minutes add up the levels, and dates shift', () => {
  assert.equal(UI.activeMinutes({ LIGHT: 100, MODERATE: 20, VIGOROUS: 0 }), 120);
  assert.equal(UI.activeMinutes(undefined), null);
  assert.equal(UI.shiftDate('2026-03-01', -1), '2026-02-28');
  assert.equal(UI.shiftDate('2026-12-31', 1), '2027-01-01');
});

test('clock times can be shown in a given time zone', () => {
  assert.match(UI.fmtClock('2026-06-01T12:00:00Z', 'Asia/Tokyo'), /(21:00|09:00\s?PM)/);
});

test('the settings an Info entry uses, as they are now', () => {
  const settings = { sex: null, maxHeartRate: null, sleepNeedBaseMinutes: 450, waistCm: 85, paFrequency: 2, paDuration: 1.5, paIntensity: 5 };
  assert.deepEqual(UI.settingRows('sleep', settings, 30), [['Sleep need', '7h 30m']]);
  assert.deepEqual(UI.settingRows('load', settings, 30), [['Sex', 'Not set'], ['Max heart rate', '187 bpm, from age']]);
  assert.deepEqual(UI.settingRows('load', { ...settings, sex: 'female', maxHeartRate: 190 }, null),
    [['Sex', 'female'], ['Max heart rate', '190 bpm, your setting']]);
  assert.equal(UI.settingRows('load', settings, null)[1][1], 'Not set, and no age in the profile');
  assert.equal(UI.settingRows('fitnessAge', settings, 30).find((r) => r[0] === 'Activity answers')[1], '2 × 1.5 × 5 = 15');
  assert.equal(UI.settingRows('fitnessAge', { ...settings, paIntensity: null }, 30).find((r) => r[0] === 'Activity answers')[1], 'Not complete');
  assert.deepEqual(UI.settingRows('steps', settings, 30), []);
  assert.deepEqual(UI.settingRows('sleepDebt', settings, 30), [['Sleep need', '7h 30m']]);
  for (const key of ['socialJetlag', 'weekdays']) {
    assert.deepEqual(UI.settingRows(key, { workDays: [0, 5, 1] }, 30), [['Work days', 'Mon, Fri, Sun']]);
  }
  assert.deepEqual(UI.settingRows('socialJetlag', { workDays: [] }, 30), [['Work days', 'None']]);
});

test('the backfill text names what Google refused', () => {
  assert.equal(UI.backfillText({ done: true, target: '2026-04-01' }), null);
  assert.match(UI.backfillText({ done: true, target: '2026-04-01', refused: ['hrv', 'ecg'] }),
    /incomplete.*refused hrv, ecg.*later day/i);
  assert.match(UI.backfillText({ done: false, target: '2026-04-01', running: true, refused: ['spo2'] }),
    /Fetching history.*refused spo2/);
});

test('a sparkline keeps missing days as gaps', (t) => {
  require('./fake-dom').install(t);
  const spark = UI.sparkline([{ date: '2026-06-01', value: 1 }, { date: '2026-06-04', value: 3 }], 'load', 'Steps');
  assert.equal(spark.children.length, 4);
  assert.deepEqual(spark.children.map((b) => b.className), ['bar', 'bar gap', 'bar gap', 'bar']);
  assert.match(spark.getAttribute('aria-label'), /2 values in 4 days/);
});

test('pace is active minutes per km, else duration', () => {
  assert.equal(UI.paceText({ distanceM: 5000, activeMin: 28, durationMin: 40 }), '5:36 /km');
  assert.equal(UI.paceText({ distanceM: 2000, durationMin: 11 }), '5:30 /km');
  for (const w of [{ distanceM: 0, durationMin: 10 }, { durationMin: 10 }, { distanceM: 100 }]) assert.equal(UI.paceText(w), '—');
});

test('pace rounds whole seconds before splitting and treats null or zero time as missing', () => {
  assert.equal(UI.paceText({ distanceM: 1001, durationMin: 5 }), '5:00 /km'); // 299.7 s, never 4:60
  assert.equal(UI.paceText({ distanceM: 1000, durationMin: 6.08 }), '6:05 /km');
  assert.equal(UI.paceText({ distanceM: 500, durationMin: 40 }), '80:00 /km');
  assert.equal(UI.paceText({ distanceM: 2000, activeMin: null, durationMin: 11 }), '5:30 /km');
  assert.equal(UI.paceText({ distanceM: 2000, activeMin: 0, durationMin: 11 }), '5:30 /km');
  for (const w of [
    { distanceM: null, activeMin: 10 },
    { distanceM: 1000, activeMin: null, durationMin: null },
    { distanceM: 1000, activeMin: 0, durationMin: 0 },
  ]) assert.equal(UI.paceText(w), '—');
});
