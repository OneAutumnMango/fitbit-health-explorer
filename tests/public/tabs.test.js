const { test } = require('node:test');
const assert = require('node:assert');
const { install, load, settle } = require('./fake-dom');
const UI = require('../../public/charts');

const ok = (data) => ({ success: true, data });
const emptyDay = (date) => ({ date, timeZone: 'UTC', hr: [], steps: [] });

test('quick Previous and Next clicks are all counted', async (t) => {
  const doc = install(t);
  load('tabs/day.js');
  const day = UI.getTab('day');
  const asked = [];
  const api = {
    getTrends: async () => ok({ range: { end: '2026-06-22' } }),
    getDay: async ({ date }) => { asked.push(date); return ok(emptyDay(date)); },
  };
  day.render(doc.body, await day.load(api), { redraw() {} });
  const button = (id) => doc.getElementById(id);
  await button('day-previous').click();
  await button('day-previous').click(); // before the redraw
  assert.equal(day.key(), '2026-06-20');
  await button('day-next').click();
  await day.load(api);
  assert.equal(asked.at(-1), '2026-06-21');
});

test('a day that cannot be loaded keeps a date picker', async (t) => {
  install(t);
  load('tabs/day.js');
  const day = UI.getTab('day');
  const api = {
    getTrends: async () => ok({ range: { end: '2026-06-22' } }),
    getDay: async () => ({ success: false, message: 'boom' }),
  };
  await assert.rejects(day.load(api), /boom/);
  const picker = day.fallback({ redraw() {} });
  assert.equal(picker.querySelector('input').value, '2026-06-22');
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
