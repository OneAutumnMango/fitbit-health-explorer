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
