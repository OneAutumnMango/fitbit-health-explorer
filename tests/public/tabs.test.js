const { test } = require('node:test');
const assert = require('node:assert');
const { install, load, settle } = require('./fake-dom');
const UI = require('../../public/charts');

const ok = (data) => ({ success: true, data });
const emptyDay = (date) => ({ date, timeZone: 'UTC', hr: [], steps: [] });

// The shell's part of a tab context: a live `date` and the way to set it.
function dated(date = null) {
  const ctx = { date, set: [], days: '30', redraw() {}, openInfo() {}, openSettings() {} };
  ctx.setDate = (next) => { ctx.set.push(next); ctx.date = next; };
  return ctx;
}

function dayApi(latest = '2026-06-22') {
  const asked = [];
  const trends = [];
  return {
    asked, trends,
    getTrends: async (q) => { trends.push(q); return ok({ range: { end: latest } }); },
    getDay: async ({ date }) => { asked.push(date); return ok(emptyDay(date)); },
  };
}

async function dayTab(t, date) {
  const doc = install(t);
  load('tabs/day.js');
  const day = UI.getTab('day');
  const api = dayApi();
  const ctx = dated(date);
  day.render(doc.body, await day.load(api, ctx), ctx);
  return { doc, day, api, ctx, $: (id) => doc.getElementById(id) };
}

test('quick Previous and Next clicks are all counted', async (t) => {
  const { day, api, ctx, $ } = await dayTab(t);
  await $('day-previous').click();
  await $('day-previous').click(); // before the redraw
  assert.equal(ctx.set.at(-1), '2026-06-20');
  await $('day-next').click();
  await day.load(api, ctx);
  assert.equal(api.asked.at(-1), '2026-06-21');
});

test('the Day tab shows the chosen date, else the latest', async (t) => {
  assert.deepEqual((await dayTab(t)).api.asked, ['2026-06-22']);
  const chosen = await dayTab(t, '2026-06-07');
  assert.deepEqual(chosen.api.asked, ['2026-06-07']);
  assert.equal(chosen.$('day-date').value, '2026-06-07');
  // The latest day is that of all the data, not of the data up to the choice.
  assert.deepEqual(chosen.api.trends, [{ days: 1 }]);
});

test('picking the latest day on the Day tab follows the latest again', async (t) => {
  const { ctx, $ } = await dayTab(t, '2026-06-21');
  await $('day-next').click();
  assert.deepEqual(ctx.set, [null]);
});

test('the Day picker does not set a future or invalid date', async (t) => {
  const { ctx, $ } = await dayTab(t, '2026-06-07');
  for (const value of ['2999-01-01', '0002-06-07', '']) {
    $('day-date').value = value;
    await $('day-date').fire('keydown', { key: 'Enter' });
    assert.equal($('day-date').value, '2026-06-07', value);
  }
  assert.deepEqual(ctx.set, []);
  $('day-date').value = '2026-06-01';
  await $('day-date').fire('keydown', { key: 'Enter' });
  assert.deepEqual(ctx.set, ['2026-06-01']);
});

test('a day that cannot be loaded keeps a date picker', async (t) => {
  install(t);
  load('tabs/day.js');
  const day = UI.getTab('day');
  const api = { ...dayApi(), getDay: async () => ({ success: false, message: 'boom' }) };
  await assert.rejects(day.load(api, dated()), /boom/);
  assert.equal(day.fallback(dated()).querySelector('input').value, '2026-06-22');
  assert.equal(day.fallback(dated('2026-06-07')).querySelector('input').value, '2026-06-07');
});

// An api that records every query; replies are empty but well formed.
function recorder() {
  const asked = [];
  const none = { series: [] };
  const replies = {
    getCachedInsights: { dashboard: { recovery: { hrv: none } }, scores: { series: [] } },
    getTrends: { metrics: [], scores: [], range: {} },
    getSleep: { nights: [] }, getTraining: [], getWorkouts: { total: 0, workouts: [] },
    getHeatmap: { days: [] }, getBody: {},
  };
  const api = Object.fromEntries(Object.entries(replies).map(([name, data]) => (
    [name, async (query) => { asked.push([name, query.date ?? null]); return ok(data); }])));
  return { api, asked };
}

const LOADS = {
  home: ['getCachedInsights', 'getSleep', 'getTrends', 'getWorkouts'],
  sleep: ['getSleep'],
  recovery: ['getCachedInsights', 'getSleep', 'getTrends'],
  training: ['getCachedInsights', 'getTraining', 'getWorkouts'],
  activity: ['getHeatmap', 'getTrends'],
  body: ['getBody'],
};

test('each tab asks for the shown date, or for none', async (t) => {
  install(t);
  for (const [id, getters] of Object.entries(LOADS)) {
    load(`tabs/${id}.js`);
    for (const date of ['2026-06-07', null]) {
      const { api, asked } = recorder();
      await UI.getTab(id).load(api, dated(date));
      assert.deepEqual(asked.sort(), getters.map((name) => [name, date]), `${id} ${date}`);
    }
  }
});

const noInsights = { insights: null, trends: { metrics: [], scores: [] }, workout: undefined, nights: [] };
const noSleep = { nights: [], skinTemp: [], regularity: { days: [] } };
const EMPTY = {
  home: noInsights,
  sleep: noSleep,
  recovery: { insights: null, records: [] },
  training: { rows: [], insights: null, workouts: { total: 0, workouts: [] }, at: 0 },
  activity: { metrics: [], heat: [] },
  body: { weight: [], height: null, bmi: [], bodyFat: [] },
};

test('a day before any data is said to have none, not to await a first sync', (t) => {
  const doc = install(t);
  for (const [id, data] of Object.entries(EMPTY)) {
    load(`tabs/${id}.js`);
    const draw = (ctx) => { doc.body.replaceChildren(); UI.getTab(id).render(doc.body, data, ctx); return doc.body.textContent; };
    const past = draw(dated('2020-01-02'));
    assert.ok(past.includes(`No data for ${UI.fmtDateYear('2020-01-02')}`), id);
    assert.match(past, /Latest/, id);
    assert.doesNotMatch(past, /sync|Wear |Weight you log/, id);
    assert.doesNotMatch(draw(dated()), /No data for/, id);
  }
});

test('home with only a rhythm notice and no data for the day says so', (t) => {
  const doc = install(t);
  load('tabs/home.js');
  UI.getTab('home').render(doc.body, { ...noInsights, insights: { dashboard: null, notice: null } }, dated('2020-01-02'));
  assert.match(doc.body.textContent, /No data for/);
});

test('workout paging asks for the shown date', async (t) => {
  const doc = install(t);
  load('tabs/training.js');
  const training = UI.getTab('training');
  for (const date of ['2026-06-07', null]) {
    const { api, asked } = pagedApi();
    const ctx = { ...dated(date), api };
    doc.body.replaceChildren();
    training.render(doc.body, await training.load(api, ctx), ctx);
    await doc.getElementById('workouts-older').click();
    assert.deepEqual(asked.at(-1), { limit: 10, offset: 10, date });
    await doc.getElementById('workouts-newer').click();
    assert.deepEqual(asked.at(-1), { limit: 10, offset: 0, date });
  }
});

function pagedApi() {
  const asked = [];
  const api = {
    getTraining: async () => ok([{ date: '2026-06-01', zones: {} }]),
    getCachedInsights: async () => ok({}),
    getWorkouts: async (q) => { asked.push(q); return ok(page(q.offset)); },
  };
  return { api, asked };
}

test('another date starts the workouts at the first page; the same date keeps the page', async (t) => {
  const doc = install(t);
  load('tabs/training.js');
  const training = UI.getTab('training');
  const { api, asked } = pagedApi();
  const ctx = { ...dated(), api };
  ctx.setDate = (next) => { ctx.date = next; };
  training.render(doc.body, await training.load(api, ctx), ctx);
  await doc.getElementById('workouts-older').click();
  await training.load(api, ctx);
  assert.equal(asked.at(-1).offset, 10);
  for (const date of ['2026-06-07', null]) {
    ctx.date = date;
    await training.load(api, ctx);
    assert.deepEqual(asked.at(-1), { limit: 10, offset: 0, date });
  }
});

test('a page reply still on its way when the date changes leaves the new date alone', async (t) => {
  const doc = install(t);
  load('tabs/training.js');
  const training = UI.getTab('training');
  const { api, asked } = pagedApi();
  const ctx = { ...dated(), api };
  training.render(doc.body, await training.load(api, ctx), ctx);
  await doc.getElementById('workouts-older').click(); // page 2 of 3
  let fail;
  const pages = api.getWorkouts;
  api.getWorkouts = () => new Promise((resolve) => { fail = () => resolve({ success: false, message: 'late' }); });
  const clicked = doc.getElementById('workouts-older').click();
  api.getWorkouts = pages;
  ctx.date = '2026-06-07';
  await training.load(api, ctx);
  fail();
  await clicked;
  await training.load(api, ctx);
  assert.equal(asked.at(-1).offset, 0);
});

const ecg = (id) => ({
  id, start: `2026-06-0${id}T10:00:00Z`, result: `RESULT_${id}`, avgHr: 60, waveform: [], scaling: 1,
});
const rhythmApi = (failing = []) => ({
  getHeartRhythm: async () => ok({ ecg: [ecg(1), ecg(2)], irn: [{ start: '2026-06-01T00:00:00Z', windows: [] }] }),
  getEcg: async ({ id }) => (failing.includes(id) ? { success: false, message: 'waveform broke' } : ok(ecg(id))),
});

test('a waveform that fails leaves the list and the notifications', async (t) => {
  const doc = install(t);
  load('tabs/rhythm.js');
  const rhythm = UI.getTab('rhythm');
  const api = rhythmApi([1]);
  rhythm.render(doc.body, await rhythm.load(api), { api });
  assert.ok(doc.getElementById('ecg-1'));
  assert.match(doc.body.textContent, /waveform broke/);
  assert.match(doc.body.textContent, /Irregular rhythm notifications/);
});

test('a redraw loaded before a newer selection does not overwrite it', async (t) => {
  const doc = install(t);
  load('tabs/rhythm.js');
  const rhythm = UI.getTab('rhythm');
  const api = rhythmApi();
  rhythm.render(doc.body, await rhythm.load(api), { api });
  const late = await rhythm.load(api); // holds ECG 1
  await doc.getElementById('ecg-1').click(); // the second one
  doc.body.replaceChildren();
  rhythm.render(doc.body, late, { api });
  await settle();
  assert.equal(doc.getElementById('ecg-1').getAttribute('aria-pressed'), 'true');
  const recording = doc.body.querySelectorAll('.stats')[0].textContent;
  assert.match(recording, /Result 2/);
  assert.doesNotMatch(recording, /Result 1/);
});

const workout = (id) => ({ id: `w${id}`, displayName: `Workout ${id}`, start: '2026-06-01T10:00:00Z' });
const page = (offset) => ({ total: 25, workouts: [workout(offset)] });

function trainingApi(held) {
  const asked = [];
  return {
    asked,
    getTraining: async () => ok([{ date: '2026-06-01', zones: {} }]),
    getCachedInsights: async () => ok({}),
    getWorkouts: ({ offset }) => {
      asked.push(offset);
      return held.on ? new Promise((resolve) => held.replies.push(() => resolve(ok(page(offset))))) : Promise.resolve(ok(page(offset)));
    },
  };
}

test('a redraw during a workout page change keeps the page asked for', async (t) => {
  const doc = install(t);
  load('tabs/training.js');
  const training = UI.getTab('training');
  const held = { on: false, replies: [] };
  const api = trainingApi(held);
  const ctx = { api, days: '30' };
  const draw = (data) => { doc.body.replaceChildren(); training.render(doc.body, data, ctx); };
  draw(await training.load(api, ctx));
  const stale = await training.load(api, ctx); // loaded before the click
  held.on = true;
  const clicked = doc.getElementById('workouts-older').click();
  held.on = false;
  await training.load(api, ctx);
  assert.equal(api.asked.at(-1), 10); // a redraw that starts now asks for the new page
  draw(stale);
  held.replies.forEach((reply) => reply());
  await clicked;
  await settle();
  assert.match(doc.body.textContent, /Workout 10/);
  assert.doesNotMatch(doc.body.textContent, /Workout 0/);
});

test('the VO2peak estimate shows its range', async (t) => {
  const doc = install(t);
  load('tabs/training.js');
  const training = UI.getTab('training');
  const fitness = { value: 40, vo2: 41.2, vo2Range: { low: 35.5, high: 46.9 } };
  training.render(doc.body, {
    rows: [{ date: '2026-06-01', zones: {} }], workouts: { total: 0, workouts: [] },
    insights: { scores: { today: { date: '2026-06-01', detail: { fitnessAge: fitness } } } },
  }, { api: {} });
  assert.match(doc.body.textContent, /likely range 35\.5–46\.9/);
});

function renderWorkout(t, fields) {
  const doc = install(t);
  load('tabs/training.js');
  UI.getTab('training').render(doc.body, {
    rows: [{ date: '2026-06-01', zones: {} }], insights: {}, at: 0,
    workouts: { total: 1, workouts: [{ id: 'a', start: '2026-06-01T10:00:00Z', ...fields }] },
  }, { api: {} });
  return doc;
}

test('workouts show steps and pace', (t) => {
  const text = renderWorkout(t, { distanceM: 5000, activeMin: 28, steps: 6100 }).body.textContent;
  assert.match(text, /Steps/);
  assert.match(text, /Pace/);
  assert.match(text, /5:36 \/km/);
  assert.ok(text.includes((6100).toLocaleString()));
});

test('workout steps and pace follow distance; missing is a dash and zero steps is shown', (t) => {
  const cells = (fields) => renderWorkout(t, fields).body.querySelectorAll('td').map((td) => td.textContent).slice(4, 7);
  assert.deepEqual(cells({}), ['—', '—', '—']);
  assert.deepEqual(cells({ steps: null }), ['—', '—', '—']);
  assert.deepEqual(cells({ steps: 0 }), ['—', '0', '—']);
});

function renderActivity(t, metrics) {
  const doc = install(t);
  load('tabs/activity.js');
  UI.getTab('activity').render(doc.body, { metrics, heat: [] }, { days: '30', openInfo() {} });
  return doc;
}

const cardOf = (doc, title) => doc.body.querySelectorAll('section')
  .find((el) => el.querySelector('h3')?.textContent === title);
const statTexts = (card) => card.querySelectorAll('div.stat').map((el) => el.textContent);
// The rows of a card's "Show values" table, without the date column.
const valueRows = (card) => {
  card.querySelector('details').fill();
  return card.querySelectorAll('tr').slice(1).map((tr) => tr.querySelectorAll('td').map((td) => td.textContent).slice(1));
};
const INTENSITY = 'Active minutes by intensity';
const ZONES = 'Active zone minutes';

test('activity charts minutes by intensity and zone minutes', (t) => {
  const doc = renderActivity(t, [{ date: '2026-06-01', activeMinutes: { LIGHT: 30, MODERATE: 12, VIGOROUS: 5 }, azmTotal: 22 }]);
  const text = doc.body.textContent;
  assert.match(text, /Active minutes by intensity/);
  assert.match(text, /Light/);
  assert.match(text, /Vigorous/);
  assert.match(text, /Active zone minutes/);
  assert.match(text, /Active and sedentary time/);
  assert.deepEqual(valueRows(cardOf(doc, INTENSITY)), [['30', '12', '5']]);
  assert.deepEqual(valueRows(cardOf(doc, ZONES)), [['22']]);
});

test('a missing activity level is a dash, not zero, and does not lower the average', (t) => {
  const doc = renderActivity(t, [
    { date: '2026-06-01', activeMinutes: { LIGHT: 30 }, azmTotal: 20 },
    { date: '2026-06-02', activeMinutes: { LIGHT: 10, MODERATE: 0 } },
    { date: '2026-06-03' },
  ]);
  // Newest first; the day without any value has no row.
  assert.deepEqual(valueRows(cardOf(doc, INTENSITY)), [['10', '0', '—'], ['30', '—', '—']]);
  assert.deepEqual(statTexts(cardOf(doc, INTENSITY)), [
    'Light, daily average20 minutes', 'Moderate, daily average0 minutes', 'Vigorous, daily average—',
  ]);
  assert.deepEqual(valueRows(cardOf(doc, ZONES)), [['20']]);
  assert.deepEqual(statTexts(cardOf(doc, ZONES)), ['Daily average20 min']);
});

test('intensity and zone minutes are empty without their own values', (t) => {
  const doc = renderActivity(t, [{ date: '2026-06-01', steps: 100, activeMinutes: { SEDENTARY: 5 } }]);
  assert.match(cardOf(doc, INTENSITY).textContent, /No data yet/);
  assert.match(cardOf(doc, ZONES).textContent, /No data yet/);
});

test('zone minutes alone are enough to show the activity tab', (t) => {
  const doc = renderActivity(t, [{ date: '2026-06-01', azmTotal: 0 }]);
  assert.doesNotMatch(doc.body.textContent, /No activity data yet/);
  assert.deepEqual(valueRows(cardOf(doc, ZONES)), [['0']]);
});

function latestNight(t, stages, timeline, fields = {}) {
  const doc = install(t);
  load('tabs/sleep.js');
  const night = {
    date: '2026-06-02', start: '2026-06-01T23:00:00Z', end: '2026-06-02T07:00:00Z',
    durationMin: 480, asleepMin: 455, efficiency: 95, stages, naps: [], ...fields,
  };
  UI.getTab('sleep').render(doc.body, {
    nights: [night], averages: { nights: 0 }, regularity: { days: [] }, spo2Night: [], skinTemp: [], timeline,
  }, { openInfo() {} });
  return cardOf(doc, 'Latest night');
}

// Timeline entries of ten minutes each, one after another from bedtime.
const segmentsOf = (...types) => types.map((type, i) => {
  const at = (n) => new Date(Date.parse('2026-06-01T23:00:00Z') + n * 600000).toISOString();
  return { type, start: at(i), end: at(i + 1), minutes: 10 };
});

test('the latest night shows time awake and the number of awakenings', (t) => {
  const card = latestNight(t, { AWAKE: 25, LIGHT: 300 }, segmentsOf('LIGHT', 'AWAKE', 'LIGHT', 'AWAKE'));
  assert.ok(statTexts(card).includes('Time awake25m'));
  assert.ok(statTexts(card).includes('Awakenings2'));
});

test('a night without stages shows neither time awake nor awakenings', (t) => {
  const text = latestNight(t, {}, []).textContent;
  assert.doesNotMatch(text, /Time awake/);
  assert.doesNotMatch(text, /Awakenings/);
});

test('a staged night without an AWAKE stage has zero awakenings and no time awake', (t) => {
  const card = latestNight(t, { LIGHT: 300, DEEP: 60 }, segmentsOf('LIGHT', 'DEEP'));
  assert.ok(statTexts(card).includes('Awakenings0'));
  assert.doesNotMatch(card.textContent, /Time awake/);
});

test('the latest night shows time to fall asleep and time in bed after waking', (t) => {
  const stats = statTexts(latestNight(t, {}, [], { toSleepMin: 12, afterWakeMin: 3 }));
  assert.ok(stats.includes('Time to fall asleep12m'));
  assert.ok(stats.includes('In bed after waking3m'));
});

test('zero minutes to fall asleep or after waking are shown as zero', (t) => {
  const stats = statTexts(latestNight(t, {}, [], { toSleepMin: 0, afterWakeMin: 0 }));
  assert.ok(stats.includes('Time to fall asleep0m'));
  assert.ok(stats.includes('In bed after waking0m'));
});

test('each of the two sleep times shows only when it is known', (t) => {
  const neither = latestNight(t, {}, [], { toSleepMin: null, afterWakeMin: null }).textContent;
  assert.doesNotMatch(neither, /Time to fall asleep|In bed after waking/);
  const one = latestNight(t, {}, [], { toSleepMin: null, afterWakeMin: 4 }).textContent;
  assert.doesNotMatch(one, /Time to fall asleep/);
  assert.match(one, /In bed after waking4m/);
});

const NEW_RECOVERY = ['Deep-sleep HRV', 'Non-REM heart rate', 'HRV entropy', 'SpO₂ range'];

async function renderRecovery(t, metrics, sleep = { hrvNight: [] }) {
  const doc = install(t);
  load('tabs/recovery.js');
  const tab = UI.getTab('recovery');
  const asked = [];
  const none = { series: [] };
  const api = {
    getCachedInsights: async (q) => { asked.push(['insights', q.days]); return ok({
      dashboard: { recovery: { hrv: none, restingHeartRate: none, respiratoryRate: none, spo2: none } },
      scores: { today: null, series: [] },
    }); },
    getTrends: async (q) => { asked.push(['trends', q.days]); return ok({ metrics }); },
    getSleep: async (q) => { asked.push(['sleep', q.days]); return ok(sleep); },
  };
  tab.render(doc.body, await tab.load(api, { days: '30' }), { openInfo() {} });
  return { doc, asked };
}

const subOf = (card) => card.querySelector('p.sub')?.textContent;
const day = (iso) => UI.fmtDate(iso);

test('recovery shows the HRV detail and SpO2 range from the trends of the same range', async (t) => {
  const { doc, asked } = await renderRecovery(t, [
    { date: '2026-06-01', hrvDeepRmssd: 40, nonRemHr: 55, hrvEntropy: 2.5, spo2: 96, spo2Low: 93, spo2High: 98 },
    { date: '2026-06-02', hrvDeepRmssd: 48, nonRemHr: 52, hrvEntropy: 3.1, spo2: 97, spo2Low: 94, spo2High: 99 },
  ]);
  assert.deepEqual(asked.sort(), [['insights', '30'], ['sleep', '30'], ['trends', '30']]);
  // Trends are oldest first; "Latest" is the newest one.
  assert.equal(subOf(cardOf(doc, 'Deep-sleep HRV')), `Latest 48 ms on ${day('2026-06-02')}`);
  assert.equal(subOf(cardOf(doc, 'Non-REM heart rate')), `Latest 52 bpm on ${day('2026-06-02')}`);
  assert.equal(subOf(cardOf(doc, 'HRV entropy')), `Latest 3.1 on ${day('2026-06-02')}`);
  assert.equal(subOf(cardOf(doc, 'SpO₂ range')), `Latest 94–99 % on ${day('2026-06-02')}`);
  assert.deepEqual(valueRows(cardOf(doc, 'Deep-sleep HRV')), [['48'], ['40']]);
  // Average, then the bounds of the band.
  assert.deepEqual(valueRows(cardOf(doc, 'SpO₂ range')), [['97', '94–99'], ['96', '93–98']]);
});

test('recovery without any of the new values shows an empty card for each', async (t) => {
  const { doc } = await renderRecovery(t, [{ date: '2026-06-01', spo2: 96 }]);
  for (const title of NEW_RECOVERY) assert.match(cardOf(doc, title).textContent, /No data yet/, title);
});

test('recovery with partial data fills only the series it has, and shows zero as zero', async (t) => {
  const { doc } = await renderRecovery(t, [
    { date: '2026-06-01', hrvEntropy: 0, spo2Low: 93, spo2High: 98 },
    { date: '2026-06-02', spo2Low: 90 }, // one bound is not a range
    { date: '2026-06-03' },
  ]);
  assert.equal(subOf(cardOf(doc, 'HRV entropy')), `Latest 0 on ${day('2026-06-01')}`);
  assert.equal(subOf(cardOf(doc, 'SpO₂ range')), `Latest 93–98 % on ${day('2026-06-01')}`);
  assert.deepEqual(valueRows(cardOf(doc, 'SpO₂ range')), [['—', '93–98']]);
  assert.match(cardOf(doc, 'Deep-sleep HRV').textContent, /No data yet/);
  assert.match(cardOf(doc, 'Non-REM heart rate').textContent, /No data yet/);
});

function renderFitness(t, vo2s, insights = {}) {
  const doc = install(t);
  load('tabs/training.js');
  UI.getTab('training').render(doc.body, {
    rows: vo2s.map((vo2Device, i) => ({ date: `2026-06-0${i + 1}`, zones: {}, vo2Device })),
    workouts: { total: 0, workouts: [] }, insights, at: 0,
  }, { api: {}, openSettings() {} });
  return cardOf(doc, 'Fitness age and VO₂peak estimate');
}

test('training shows the newest Google VO2 max and its date without the app estimate', (t) => {
  const card = renderFitness(t, [41, 43.5, null]);
  assert.match(card.textContent, /No estimate yet/);
  assert.ok(statTexts(card).includes(`VO₂ max (Google)43.5 mL/kg/minas of ${day('2026-06-02')}`));
});

test('training shows the Google VO2 max next to the app estimate', (t) => {
  const card = renderFitness(t, [44], { scores: { today: { date: '2026-06-01', detail: { fitnessAge: { value: 40, vo2: 41 } } } } });
  assert.match(card.textContent, /VO₂peak estimate41/);
  assert.match(card.textContent, /VO₂ max \(Google\)44/);
});

test('training without a Google VO2 max does not show the stat', (t) => {
  assert.doesNotMatch(renderFitness(t, [null, undefined]).textContent, /VO₂ max \(Google\)/);
});

function renderBody(t, data) {
  const doc = install(t);
  load('tabs/body.js');
  UI.getTab('body').render(doc.body, { weight: [], height: null, bmi: [], bodyFat: [], ...data }, {});
  return doc;
}

test('body fat alone is shown instead of the no-weight empty state', (t) => {
  const doc = renderBody(t, { height: 180, bodyFat: [{ date: '2026-06-01', pct: 21.5 }] });
  assert.doesNotMatch(doc.body.textContent, /Weight you log in the Fitbit app/);
  assert.match(subOf(cardOf(doc, 'Body fat')), /^Latest 21\.5 % on /);
  assert.match(cardOf(doc, 'Weight').textContent, /No data yet/);
  assert.match(cardOf(doc, 'BMI').textContent, /No weight recorded/);
});

test('weight without body fat keeps the weight and has an empty body fat card', (t) => {
  const doc = renderBody(t, { weight: [{ date: '2026-06-01', kg: 80 }] });
  assert.match(subOf(cardOf(doc, 'Weight')), /^Latest 80 kg on /);
  assert.match(cardOf(doc, 'Body fat').textContent, /No data yet/);
  assert.match(cardOf(doc, 'BMI').textContent, /Needs your height/);
});

test('body fat shows the newest value first, and a zero as zero', (t) => {
  const doc = renderBody(t, { bodyFat: [{ date: '2026-06-01', pct: 22 }, { date: '2026-06-02', pct: 0 }] });
  assert.equal(subOf(cardOf(doc, 'Body fat')), `Latest 0 % on ${UI.fmtDateYear('2026-06-02')}`);
  assert.deepEqual(valueRows(cardOf(doc, 'Body fat')), [['0'], ['22']]);
});

test('body with neither weight nor body fat keeps the big empty state', (t) => {
  const doc = renderBody(t, {});
  assert.match(doc.body.textContent, /No weight or body fat recorded in this range/);
  assert.equal(cardOf(doc, 'Body fat'), undefined);
});

const metric = (current, average, difference, count = 7) => ({ current, average, difference, count });
const COMPARED = 'Compared with your average';

function renderHome(t, compare) {
  const doc = install(t);
  load('tabs/home.js');
  UI.getTab('home').render(doc.body, {
    insights: {
      dashboard: { profile: {}, sleep: { latest: null }, activity: {}, recovery: { restingHeartRate: {} } },
      scores: { today: null }, compare,
    },
    trends: { metrics: [], scores: [] }, workout: undefined, nights: [],
  }, { openInfo() {}, openSettings() {} });
  return doc;
}

const comparison = (date, fields = {}) => ({
  date, headline: 'You slept 1h below your sleep need.',
  steps: metric(4500, 4000, 500), sleep: metric(420, 450, -30), restingHr: metric(60, 60, 0), ...fields,
});

test('home compares the day with your average after the scores', (t) => {
  const doc = renderHome(t, comparison('2026-06-01'));
  const headings = doc.body.querySelectorAll('h2').map((el) => el.textContent);
  assert.equal(headings[1], COMPARED);
  const card = cardOf(doc, 'vs your 7-day average');
  assert.match(card.textContent, /You slept 1h below your sleep need\./);
  assert.deepEqual(statTexts(card), [
    `Steps${UI.fmtNum(4500)} steps500 above ${UI.fmtNum(4000)}`,
    'Time asleep7h 0m30m below 7h 30m',
    'Resting heart rate60 bpmsame as 60',
  ]);
  assert.doesNotMatch(card.textContent, /so far/);
});

test('home shows missing values as a dash and zero as zero, without a headline', (t) => {
  const doc = renderHome(t, comparison('2026-06-01', {
    headline: null, steps: metric(0, 0, 0), sleep: metric(null, 450, null), restingHr: metric(60, null, null, 2),
  }));
  const card = cardOf(doc, 'vs your 7-day average');
  assert.deepEqual(statTexts(card), [
    'Steps0 stepssame as 0', 'Time asleep—average 7h 30m', 'Resting heart rate60 bpmneeds 3 earlier days',
  ]);
  assert.equal(card.querySelectorAll('p').length, 1); // only the date
});

test('home marks steps "so far" only when the compared day is today in local time', (t) => {
  const zone = process.env.TZ;
  process.env.TZ = 'Pacific/Auckland';
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-01T20:00:00Z') }); // 2 June there
  const soFar = (date, fields) => statTexts(cardOf(renderHome(t, comparison(date, fields)), 'vs your 7-day average'))
    .map((text) => text.includes('so far'));
  assert.deepEqual(soFar('2026-06-02'), [true, false, false]);
  assert.deepEqual(soFar('2026-06-01'), [false, false, false]);
  assert.deepEqual(soFar('2026-06-02', { steps: metric(null, 4000, null) }), [false, false, false]);
});

test('home without a comparison has no section for it', (t) => {
  assert.doesNotMatch(renderHome(t, null).body.textContent, new RegExp(COMPARED));
});

test('the empty Body tab mentions body fat too', (t) => {
  const doc = install(t);
  load('tabs/body.js');
  UI.getTab('body').render(doc.body, EMPTY.body, dated());
  assert.match(doc.body.textContent, /No weight or body fat recorded in this range/);
  assert.match(doc.body.textContent, /body fat appears here/i);
});

test('info shows one card at a time, chosen by its sub-tab', (t) => {
  const doc = install(t);
  window.INFO_CONTENT = {
    stats: { x: { title: 'X', label: '', what: '', how: [], inputs: '', limits: [], refs: [] } },
    references: [{ n: 1, title: 'R' }], heartRhythm: ['h'],
  };
  load('tabs/info.js');
  const info = UI.getTab('info');
  const draw = () => {
    const root = doc.createElement('div');
    doc.body.replaceChildren(root);
    info.render(root, { settings: null, detail: {} }, { openSettings() {} });
  };
  const $ = (id) => doc.getElementById(id);
  const shown = () => ['x', 'heart-rhythm', 'references'].filter((key) => !$(`info-${key}`).hidden);
  const current = () => doc.body.querySelectorAll('a[aria-current]').map((a) => a.getAttribute('href'));

  draw();
  assert.deepEqual(shown(), ['x']);
  assert.deepEqual(current(), ['#info/x']);

  info.reveal('heart-rhythm');
  assert.deepEqual(shown(), ['heart-rhythm']);
  assert.deepEqual(current(), ['#info/heart-rhythm']);

  info.reveal('ref-1'); // a reference number opens the list holding it
  assert.deepEqual(shown(), ['references']);

  draw(); // a redraw keeps the card
  assert.deepEqual(shown(), ['references']);

  info.reveal('nothing');
  assert.deepEqual(shown(), ['references']);
});

const BREATHING = 'Breathing rate by sleep stage';
const OVERNIGHT_HRV = 'Overnight HRV';
const GOOGLE_ZONES = 'Time in Google’s heart rate zones';

function renderSleep(t, fields, prepare) {
  const doc = install(t);
  prepare?.(); // after install, which sets the globals and restores them
  load('tabs/sleep.js');
  UI.getTab('sleep').render(doc.body, {
    nights: [], averages: { nights: 0 }, regularity: { days: [] }, spo2Night: [], timeline: [],
    skinTemp: [{ date: '2026-06-01', value: 33 }], respSleep: [], ...fields,
  }, { openInfo() {} });
  return cardOf(doc, BREATHING);
}

test('sleep charts the breathing rate of each stage', (t) => {
  const card = renderSleep(t, { respSleep: [{ date: '2026-06-01', full: 14, deep: 13, light: 14.5, rem: null }] });
  assert.deepEqual(valueRows(card), [['14', '13', '14.5', '—']]);
  assert.match(renderSleep(t, {}).textContent, /No data yet.*one night/);
});

test('breathing rate alone is enough to show the sleep tab', (t) => {
  const card = renderSleep(t, { skinTemp: [], respSleep: [{ date: '2026-06-01', full: 14 }] });
  assert.ok(card);
});

test('recovery charts the HRV of the latest night', async (t) => {
  const { doc } = await renderRecovery(t, [], { hrvNight: [
    { ts: '2026-06-02T03:00:00Z', rmssd: 41, sdnn: 50 }, { ts: '2026-06-02T03:05:00Z', rmssd: null, sdnn: 55 },
  ] });
  assert.deepEqual(valueRows(cardOf(doc, OVERNIGHT_HRV)), [['41']]);
  const empty = await renderRecovery(t, []);
  const text = cardOf(empty.doc, OVERNIGHT_HRV).textContent;
  assert.match(text, /No data yet.*no night was recorded in this range/);
  assert.doesNotMatch(text, /latest night/);
});

function renderZones(t, rows) {
  const doc = install(t);
  load('tabs/training.js');
  UI.getTab('training').render(doc.body, {
    rows: rows.map((row, i) => ({ date: `2026-06-0${i + 1}`, zones: {}, zoneMin: null, hrZones: null, ...row })),
    workouts: { total: 0, workouts: [] }, insights: {}, at: 0,
  }, { api: {}, openSettings() {} });
  return doc;
}

test('training charts Google’s zone minutes and gives the latest bounds as text', (t) => {
  const doc = renderZones(t, [
    { zoneMin: { light: 30, moderate: 5, vigorous: null, peak: 0 }, hrZones: { light: { min: 1, max: 2 } } },
    { hrZones: {
      light: { min: 90, max: 110 }, moderate: { min: null, max: 130 }, vigorous: { min: 131, max: null },
      peak: { min: null, max: null },
    } },
    {},
  ]);
  const card = cardOf(doc, GOOGLE_ZONES);
  assert.deepEqual(statTexts(card), [
    'Light90–110 bpm', 'Moderateup to 130 bpm', 'Vigorousfrom 131 bpm', 'Peak—',
  ]);
  assert.match(card.textContent, new RegExp(`Zone limits on ${day('2026-06-02')}`));
  assert.doesNotMatch(card.textContent, /null|undefined/);
  assert.deepEqual(valueRows(card), [['30', '5', '—', '0']]);
  assert.ok(cardOf(doc, 'Heart rate zones'));
});

test('training without Google zones says what it needs', (t) => {
  assert.match(cardOf(renderZones(t, [{}]), GOOGLE_ZONES).textContent, /No data yet.*one day/);
});

const allOf = (el) => el.children.flatMap((c) => [c, ...allOf(c)]);
const classed = (el, name) => allOf(el).filter((c) => (c.getAttribute('class') || '').split(' ').includes(name));

test('the breathing series differ by line or marker shape, not colour alone, in chart and legend', (t) => {
  // Draw the charts at once, which the fake DOM otherwise never does.
  const drawAtOnce = () => {
    globalThis.requestAnimationFrame = (fn) => fn();
    globalThis.ResizeObserver = class {
      constructor(changed) { this.changed = changed; }
      observe(el) { el.clientWidth = 600; this.changed(); }
    };
  };
  const rates = (date) => ({ date, full: 14, deep: 13, light: 15, rem: 16 });
  const card = renderSleep(t, { respSleep: [rates('2026-06-01'), rates('2026-06-02')] }, drawAtOnce);
  const legend = card.querySelector('.legend');
  const plot = card.querySelector('.chart');
  // The look of a series' line and marker, with the colour class left out.
  const look = (el, colour) => ({
    line: classed(el, 'chart-line').filter((c) => classed({ children: [c] }, colour).length)
      .map((c) => c.getAttribute('class').replace(colour, '').trim())[0],
    marker: classed(el, 'chart-dot').filter((c) => classed({ children: [c] }, colour).length).map((c) => c.tagName)[0],
  });
  const colours = ['c-text', 'c-deep', 'c-light', 'c-rem'];
  const drawn = colours.map((colour) => look(plot, colour));
  assert.equal(new Set(drawn.slice(1).map((d) => d.line)).size, 3, 'line styles');
  assert.equal(new Set(drawn.slice(1).map((d) => d.marker)).size, 3, 'marker shapes');
  assert.deepEqual(colours.map((colour) => look(legend, colour)), drawn);
});

test('overnight HRV names its night, which may be before the header date', async (t) => {
  const nights = [
    { date: '2026-06-01', start: '2026-05-31T23:00:00Z' },
    { date: '2026-06-03', start: null }, // only a nap
  ];
  for (const hrvNight of [[{ ts: '2026-06-01T03:00:00Z', rmssd: 41 }], []]) {
    const { doc } = await renderRecovery(t, [], { nights, hrvNight });
    assert.equal(subOf(cardOf(doc, OVERNIGHT_HRV)), `Night ending ${day('2026-06-01')}`);
  }
});

const TIMING = ['Social jetlag', 'Bedtime and wake spread', 'Sleep debt'];

// The three sleep timing cards, drawn with `timing` and the header date `date`.
function timingCards(t, { jetlag, spread, debt, workDays = [1, 2, 3, 4, 5] } = {}, date = null) {
  const doc = install(t);
  load('tabs/sleep.js');
  const opened = [];
  UI.getTab('sleep').render(doc.body, {
    nights: [], averages: { nights: 0 }, regularity: { days: [] }, spo2Night: [], timeline: [],
    skinTemp: [{ date: '2026-06-01', value: 33 }],
    timing: {
      jetlag: { minutes: 75, freeMid: 270, workMid: 195, freeNights: 8, workNights: 20, ...jetlag },
      spread: { onsetSdMin: 42, wakeSdMin: 65, nights: 28, ...spread },
      debt: { minutes: 190, days: 13, ...debt },
      workDays,
      end: '2026-06-01',
    },
  }, { date, openInfo: (key) => opened.push(key) });
  return { cards: TIMING.map((title) => cardOf(doc, title)), opened };
}

const noJetlag = (freeNights, workNights) => ({ minutes: null, freeMid: null, workMid: null, freeNights, workNights });

test('sleep timing cards show their values, each with an info button', async (t) => {
  const { cards, opened } = timingCards(t);
  const clock = (h, m) => new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  assert.deepEqual(statTexts(cards[0]), [
    'Difference1h 15m', `Mid-sleep, free days${clock(4, 30)}8 nights`, `Mid-sleep, work days${clock(3, 15)}20 nights`,
  ]);
  assert.deepEqual(statTexts(cards[1]), ['Bedtime±42m', 'Wake time±1h 5m']);
  assert.deepEqual(statTexts(cards[2]), ['Shortfall3h 10m13 days with data']);
  for (const card of cards) await card.querySelector('button.info-btn').click();
  assert.deepEqual(opened, ['socialJetlag', 'sleepSpread', 'sleepDebt']);
});

test('sleep timing of zero is shown as zero, and one cancelled time as a dash', (t) => {
  const { cards } = timingCards(t, { jetlag: { minutes: 0 }, spread: { onsetSdMin: 0, wakeSdMin: null }, debt: { minutes: 0 } });
  assert.equal(statTexts(cards[0])[0], 'Difference0m');
  assert.deepEqual(statTexts(cards[1]), ['Bedtime±0m', 'Wake time—']);
  assert.match(statTexts(cards[2])[0], /^Shortfall0m/);
});

test('sleep timing under its minimum says how many more are needed, with an info button', (t) => {
  const { cards } = timingCards(t, {
    jetlag: noJetlag(0, 6), spread: { onsetSdMin: null, wakeSdMin: null, nights: 6 }, debt: { minutes: null, days: 7 },
  });
  assert.match(cards[0].textContent, /Needs 3 more free nights in the 28 days up to /);
  assert.match(cards[1].textContent, /Needs 1 more night in the 28 days up to /);
  assert.match(cards[2].textContent, /Needs 3 more days with sleep data in the 14 days up to /);
  for (const card of cards) assert.ok(card.querySelector('button.info-btn'));
  const both = timingCards(t, { jetlag: noJetlag(2, 1) }).cards[0];
  assert.match(both.textContent, /Needs 1 more free night and 4 more work nights/);
});

test('sleep timing cards name their window and the date it ends on', (t) => {
  for (const fields of [{}, { jetlag: noJetlag(0, 0), spread: { nights: 0 }, debt: { minutes: null, days: 0 } }]) {
    const { cards } = timingCards(t, fields);
    [28, 28, 14].forEach((days, i) => {
      assert.ok(cards[i].textContent.includes(`Last ${days} days, ending ${day('2026-06-01')}`), cards[i].textContent);
    });
  }
});

test('sleep timing needs are counted up to a chosen date', (t) => {
  const { cards } = timingCards(t, { jetlag: noJetlag(3, 2) }, '2026-06-01');
  assert.ok(cards[0].textContent.includes(`Needs 3 more work nights in the 28 days up to ${day('2026-06-01')}.`));
});

test('social jetlag without both kinds of day points to Settings', (t) => {
  for (const workDays of [[], [0, 1, 2, 3, 4, 5, 6]]) {
    const [card] = timingCards(t, { jetlag: noJetlag(0, 28), workDays }).cards;
    assert.match(card.textContent, /Needs both work days and free days\. Set them in Settings\./);
  }
});

test('sleep timing with enough nights but no average never asks for more', (t) => {
  const { cards } = timingCards(t, {
    jetlag: noJetlag(3, 5), spread: { onsetSdMin: null, wakeSdMin: null, nights: 7 }, debt: { minutes: null, days: 12 },
  });
  assert.match(cards[0].textContent, /No average/);
  assert.match(cards[1].textContent, /No average/);
  assert.match(cards[2].textContent, /No sleep need/);
  for (const card of cards) assert.doesNotMatch(card.textContent, /Needs|more|-\d/);
});

test('social jetlag with one work day a week asks for a second, not for more nights', (t) => {
  const [card] = timingCards(t, { jetlag: noJetlag(24, 4), workDays: [1] }).cards;
  assert.match(card.textContent, /Needs at least 2 work days a week\. Set them in Settings\./);
  assert.doesNotMatch(card.textContent, /more work night/);
  const two = timingCards(t, { jetlag: noJetlag(20, 4), workDays: [1, 2] }).cards[0];
  assert.match(two.textContent, /Needs 1 more work night/);
});

const CAUSES = 'Stress, alcohol, travel and hard exercise can cause this.';
const DIFFERENT = 'Your body looks different from usual.';
const NOT_A_FINDING = /ill|sick|infection/i;

const vitals = (fields = {}) => ({
  date: '2026-06-02', level: 'normal', baselineBpm: 60, baselineNights: 40,
  nights: [{ date: '2026-06-01', restingHr: 64 }, { date: '2026-06-02', restingHr: 65 }],
  context: { respiratoryRate: { value: 15.2, z: 1.4, count: 28 }, hrv: { value: 38, z: -0.8, count: 28 } },
  ...fields,
});

function vitalsCard(t, value, date = null) {
  const doc = install(t);
  load('tabs/recovery.js');
  const opened = [];
  const none = { series: [] };
  UI.getTab('recovery').render(doc.body, {
    insights: {
      dashboard: { recovery: { hrv: none, restingHeartRate: none, respiratoryRate: none, spo2: none } },
      scores: { today: null, series: [] }, vitals: value,
    },
    records: [], hrvNight: [],
  }, { date, openInfo: (key) => opened.push(key) });
  return { card: cardOf(doc, 'Vitals watch'), opened };
}

test('the vitals watch card names an alert or warning in words, with its date and causes', async (t) => {
  for (const [level, word] of [['alert', 'Alert'], ['warning', 'Warning']]) {
    const { card, opened } = vitalsCard(t, vitals({ level }));
    const text = card.textContent;
    for (const part of [DIFFERENT, CAUSES, word, `Result for ${day('2026-06-02')}`]) assert.ok(text.includes(part), part);
    assert.doesNotMatch(text, NOT_A_FINDING);
    await card.querySelector('button.info-btn').click();
    assert.deepEqual(opened, ['vitalsWatch']);
  }
});

test('the vitals watch card shows a normal result and the context against usual', (t) => {
  const { card } = vitalsCard(t, vitals());
  assert.match(card.textContent, /No warning: resting heart rate was not 3 bpm or more above your usual on both days\./);
  assert.ok(!card.textContent.includes(DIFFERENT));
  assert.doesNotMatch(card.textContent, /Alert|Warning/);
  assert.doesNotMatch(card.textContent, NOT_A_FINDING);
  assert.deepEqual(statTexts(card), [
    `${day('2026-06-01')}64 bpm`, `${day('2026-06-02')}65 bpm`, 'Usual60 bpmmedian of 40 days',
    'Respiratory rate15.2 breaths/min+1.4 SD from usual', 'HRV38 ms-0.8 SD from usual',
  ]);
});

test('vitals context that is missing or short is a dash or a count, never zero', (t) => {
  const { card } = vitalsCard(t, vitals({
    context: { respiratoryRate: { value: null, z: null, count: 20 }, hrv: { value: 38, z: null, count: 11 } },
  }));
  assert.deepEqual(statTexts(card).slice(3), ['Respiratory rate—none this day', 'HRV38 msneeds 3 more earlier days']);
  const flat = vitalsCard(t, vitals({
    context: { respiratoryRate: { value: 15, z: 0, count: 14 }, hrv: { value: 38, z: null, count: 14 } },
  })).card;
  assert.deepEqual(statTexts(flat).slice(3), ['Respiratory rate15 breaths/min0 SD from usual', 'HRV38 msno variation to compare with']);
});

test('the vitals watch without a level says what is missing', (t) => {
  const short = vitalsCard(t, vitals({ level: null, baselineBpm: null, baselineNights: 4 })).card;
  assert.ok(short.textContent.includes(`Needs 3 more nights of resting heart rate in the 90 days before ${day('2026-06-01')}.`));
  assert.doesNotMatch(short.textContent, /Usual|No warning/);
  const one = vitalsCard(t, vitals({ level: null, baselineBpm: null, baselineNights: 6 })).card;
  assert.match(one.textContent, /Needs 1 more night of/);
  const gap = vitalsCard(t, vitals({
    level: null, nights: [{ date: '2026-06-01', restingHr: null }, { date: '2026-06-02', restingHr: 65 }],
  })).card;
  assert.ok(gap.textContent.includes(`No resting heart rate for ${day('2026-06-01')}, the night before. Both nights are needed.`));
  assert.equal(statTexts(gap)[0], `${day('2026-06-01')}—`);
  for (const card of [short, one, gap]) {
    assert.doesNotMatch(card.textContent, NOT_A_FINDING);
    assert.ok(card.querySelector('button.info-btn'));
  }
});

test('without vitals the card leads with the cause, then the general rule', (t) => {
  const rule = 'In general, it needs resting heart rate on two nights in a row and on at least 7 earlier nights.';
  for (const [date, cause] of [
    [null, 'No recent resting heart rate data.'],
    ['2026-06-01', 'No resting heart rate recent enough to give a result for the shown date.'],
  ]) {
    const { card } = vitalsCard(t, null, date);
    assert.ok(card.querySelector('div.empty-state').querySelector('p').textContent.startsWith(`${cause} ${rule}`), cause);
    assert.doesNotMatch(card.textContent, NOT_A_FINDING);
    assert.ok(card.querySelector('button.info-btn'));
  }
});

function homeNotice(t, value) {
  const doc = install(t);
  load('tabs/home.js');
  UI.getTab('home').render(doc.body, { ...noInsights, nights: [], insights: { dashboard: null, vitals: value }, workout: { start: '2026-06-02T10:00:00Z' } },
    { openInfo() {}, openSettings() {} });
  return doc.body.querySelector('div.alert');
}

test('home shows a vitals warning or alert with its date and a link to Recovery', (t) => {
  for (const [level, word] of [['alert', 'Alert'], ['warning', 'Warning']]) {
    const box = homeNotice(t, vitals({ level }));
    for (const part of [DIFFERENT, CAUSES, word, day('2026-06-02')]) assert.ok(box.textContent.includes(part), part);
    assert.equal(box.querySelector('a').getAttribute('href'), '#recovery');
    assert.doesNotMatch(box.textContent, NOT_A_FINDING);
  }
});

test('home has no vitals notice for a normal, unknown or missing result', (t) => {
  for (const value of [vitals(), vitals({ level: null }), null]) assert.equal(homeNotice(t, value), null);
});

const METRICS = ['steps', 'asleepMin', 'restingHr', 'hrv', 'azm', 'load', 'weight'];
const DAY_METRICS = [...METRICS.slice(0, -1), 'bedtime', 'wake', 'efficiency', 'sleepScore', 'recovery'];
const filledWith = (keys, value) => Object.fromEntries(keys.map((key) => [key, value]));
const period = (key, name, values = {}, counts = {}) => ({
  [key]: name, values: { ...filledWith(METRICS, null), ...values }, counts: { ...filledWith(METRICS, 0), ...counts },
});
const weekdayRow = (weekday, values = {}, counts = {}) => ({
  weekday, values: { ...filledWith(DAY_METRICS, null), ...values }, counts: { ...filledWith(DAY_METRICS, 0), ...counts },
});

function longTerm(fields = {}) {
  return {
    end: '2026-06-10', workDays: [5, 1],
    weeks: [period('start', '2026-06-01', { steps: 8000.4 }, { steps: 7 }), period('start', '2026-06-08', {}, { steps: 2 })],
    months: [
      period('month', '2026-05', { steps: 7000.2, asleepMin: 400 }, { steps: 30, asleepMin: 30 }),
      period('month', '2026-06', { steps: 8000.4 }, { steps: 9, asleepMin: 3 }),
    ],
    monthChange: {
      ...filledWith(METRICS, { current: null, previous: null, difference: null }),
      steps: { current: 8000.4, previous: 7000.2, difference: 1000.2 },
      asleepMin: { current: null, previous: 400, difference: null },
    },
    weekdays: [1, 2, 3, 4, 5, 6, 0].map((day) => (day === 1
      ? weekdayRow(1, { steps: 9000.6, asleepMin: 437.5, bedtime: 1395.2, wake: 405, restingHr: 58.25 },
        { steps: 12, asleepMin: 12, bedtime: 12, wake: 12, restingHr: 12 })
      : weekdayRow(day, {}, { steps: 2, bedtime: day === 2 ? 5 : 0 }))),
    ...fields,
  };
}

function trendsTab(t, data = longTerm(), ctx = {}) {
  const doc = install(t);
  load('tabs/trends.js');
  const opened = [];
  UI.getTab('trends').render(doc.body, data, { date: null, openInfo: (key) => opened.push(key), ...ctx });
  const select = doc.getElementById('trends-measure');
  const choose = (value) => { select.value = value; return select.fire('change'); };
  return { doc, opened, select, choose, card: (title) => cardOf(doc, title) };
}

const CARDS = ['Weekly averages', 'Monthly averages', 'By day of the week'];
const cellsOf = (card) => card.querySelector('tbody').querySelectorAll('tr')
  .map((tr) => tr.querySelectorAll('td').map((td) => td.textContent));
const clockAt = (h, m) => new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

test('Trends asks for the long-term view of the header date', async (t) => {
  install(t);
  load('tabs/trends.js');
  const asked = [];
  await UI.getTab('trends').load({ getLongTerm: async (q) => { asked.push(q); return ok(longTerm()); } },
    { days: '30', date: '2026-06-01' });
  assert.deepEqual(asked, [{ date: '2026-06-01' }]);
});

test('Trends has a measure select and three cards, each with an info button', async (t) => {
  const { select, card, opened, doc } = trendsTab(t);
  assert.deepEqual(select.querySelectorAll('option').map((o) => o.getAttribute('value')),
    ['steps', 'asleepMin', 'restingHr', 'hrv', 'azm', 'load', 'weight', 'efficiency', 'sleepScore', 'recovery']);
  const group = select.querySelector('optgroup');
  assert.equal(group.getAttribute('label'), 'By weekday only');
  assert.deepEqual(group.querySelectorAll('option').map((o) => o.getAttribute('value')), ['efficiency', 'sleepScore', 'recovery']);
  for (const title of CARDS) await card(title).querySelector('button.info-btn').click();
  assert.deepEqual(opened, ['longTerm', 'longTerm', 'weekdays']);
  assert.equal(doc.body.querySelectorAll('figure').length, 3);
  assert.match(doc.body.textContent, /header's time range does not apply/);
  assert.match(doc.body.textContent, /current week and month may be partial/);
});

test('Trends compares the shown month with the one before', (t) => {
  const { card } = trendsTab(t);
  const texts = statTexts(card('Monthly averages'));
  assert.match(texts[0], /^This month \(.*2026\)8,000/);
  assert.match(texts[1], /^Last month \(.*2026\)7,000/);
  assert.equal(texts[2], 'Difference+1,000');
});

test('Trends says how many more days a missing month needs, and follows the measure', async (t) => {
  const { card, choose, doc } = trendsTab(t);
  await choose('asleepMin');
  const texts = statTexts(card('Monthly averages'));
  assert.match(texts[0], /—only 3 of 5 days$/); // a month long closed
  assert.match(texts[1], /6h 40m$/);
  assert.equal(texts[2], 'Difference—');
  assert.equal(doc.body.querySelectorAll('select').length, 1);
});

test('the weekday table prints clock times and durations, marks work days and counts short days', (t) => {
  const { card } = trendsTab(t);
  const weekdays = card('By day of the week');
  assert.match(weekdays.textContent, /Nights count on the day you wake up\./);
  const rows = cellsOf(weekdays);
  assert.deepEqual(rows.map((r) => r[0]),
    ['Monday · work day', 'Tuesday', 'Wednesday', 'Thursday', 'Friday · work day', 'Saturday', 'Sunday']);
  assert.deepEqual(rows[0].slice(1, 4), ['7h 18m', clockAt(23, 15), clockAt(6, 45)]);
  assert.ok(rows[0].includes('9,001') && rows[0].includes('58.3'));
  assert.ok(rows[1].includes('2 of 4'));
  assert.equal(rows[1][2], '—'); // enough bedtimes that cancel out
  assert.doesNotMatch(weekdays.textContent, /needs 0|best/i);
});

test('the weekday chart is left out for weight, and weekday-only measures have no periods', async (t) => {
  const { card, choose } = trendsTab(t);
  const chart = () => card('By day of the week').querySelector('figure');
  assert.ok(chart());
  await choose('weight');
  assert.equal(chart(), null);
  assert.match(card('By day of the week').textContent, /not compared by weekday/);
  assert.match(card('Weekly averages').textContent, /weight/);
  await choose('recovery');
  assert.match(card('Weekly averages').textContent, /not computed/);
  assert.match(card('Monthly averages').textContent, /not computed/);
});

// Periods without any average, ending on `end`, where an earlier one is fuller than the last.
function short(end) {
  return longTerm({
    end,
    weeks: [period('start', '2026-01-05', {}, { steps: 2 }), period('start', end, {}, { steps: 1 })],
    months: [period('month', '2026-01', {}, { steps: 4 }), period('month', end.slice(0, 7), {}, { steps: 2 })],
    monthChange: filledWith(METRICS, { current: null, previous: null, difference: null }),
  });
}

test('what is still needed is counted from the current week and month', (t) => {
  const { card } = trendsTab(t, short(UI.localToday()));
  assert.match(card('Weekly averages').textContent, /This week has 1 of 3 days with steps; needs 2 more\./);
  assert.match(card('Monthly averages').textContent, /This month has 2 of 5 days with steps; needs 3 more\./);
  const texts = statTexts(card('Monthly averages'));
  assert.match(texts[0], /—needs 3 more days$/);
  assert.match(texts[1], /—only 4 of 5 days$/);
});

test('closed periods are never said to need more', async (t) => {
  // An earlier date picked, and latest data that stopped long ago.
  for (const ctx of [{ date: '2026-02-10' }, { date: null }]) {
    const { card } = trendsTab(t, short('2026-02-10'), ctx);
    assert.match(card('Weekly averages').textContent, /The week of .* has only 1 of 3 days with steps\./);
    assert.match(card('Monthly averages').textContent, /.*2026 has only 2 of 5 days with steps\./);
    assert.match(statTexts(card('Monthly averages'))[0], /—only 2 of 5 days$/);
    for (const title of ['Weekly averages', 'Monthly averages']) assert.doesNotMatch(card(title).textContent, /needs \d+ more/);
  }
});

test('a short weekday chart says the count is one weekday’s', async (t) => {
  const open = trendsTab(t);
  await open.choose('recovery');
  assert.match(open.card('By day of the week').textContent,
    /No weekday has 4 values of recovery\. The most any one weekday has is 0, so it needs 4 more\./);
  const past = trendsTab(t, longTerm(), { date: '2026-06-10' });
  await past.choose('recovery');
  assert.match(past.card('By day of the week').textContent, /any one weekday has is 0\./);
  assert.doesNotMatch(past.card('By day of the week').textContent, /needs 4 more/);
});

test('a date before all data shows no data for that day, not empty cards', (t) => {
  const zero = longTerm({
    end: '2020-01-01',
    weeks: [period('start', '2019-12-30')],
    months: [period('month', '2019-12'), period('month', '2020-01')],
    weekdays: [1, 2, 3, 4, 5, 6, 0].map((day) => weekdayRow(day)),
  });
  const { doc } = trendsTab(t, zero, { date: '2020-01-01' });
  assert.equal(doc.body.querySelectorAll('section').length, 0);
  assert.match(doc.body.querySelector('div.empty-state').textContent, /^○?No data for /);
});

test('Trends without data shows one big empty state', (t) => {
  const none = { end: null, workDays: [1], weeks: [], months: [], monthChange: {}, weekdays: [] };
  const { doc } = trendsTab(t, none);
  const empty = doc.body.querySelectorAll('div.empty-state');
  assert.equal(empty.length, 1);
  assert.match(empty[0].className, /big/);
  assert.match(empty[0].textContent, /3 days.*5.*4/);
  assert.equal(doc.body.querySelectorAll('section').length, 0);
});
