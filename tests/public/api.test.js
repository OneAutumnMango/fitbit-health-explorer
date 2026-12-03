const { test } = require('node:test');
const assert = require('node:assert');
const { createApi } = require('../../public/api');

function fake(replies = {}) {
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, ...opts });
    const reply = replies[url.split('?')[0]] || { success: true };
    return { json: async () => reply };
  };
  return { calls, api: createApi(fetchFn) };
}

test('getInsights syncs and then reads the cache', async () => {
  const { calls, api } = fake({ '/api/insights': { success: true, data: 1 } });
  assert.deepEqual(await api.getInsights({ days: 7 }), { success: true, data: 1 });
  assert.deepEqual(calls.map((c) => [c.method || 'GET', c.url]),
    [['POST', '/api/sync'], ['GET', '/api/insights?days=7']]);
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
});
test('a failed sync is returned as is', async () => {
  const { calls, api } = fake({ '/api/sync': { success: false, message: 'm' } });
  assert.deepEqual(await api.getInsights({ days: 7 }), { success: false, message: 'm' });
  assert.equal(calls.length, 1);
});
test('a rejected fetch becomes a failure result', async () => {
  const api = createApi(async () => { throw new Error('offline'); });
  assert.deepEqual(await api.status(), { success: false, message: 'offline' });
  assert.deepEqual(await api.getInsights({ days: 7 }), { success: false, message: 'offline' });
});
test('every POST is JSON', async () => {
  const { calls, api } = fake();
  await api.completeAuth('http://x/?code=c');
  await api.logout();
  assert.deepEqual(calls.map((c) => c.url), ['/api/auth/complete', '/api/auth/disconnect']);
  for (const c of calls) assert.equal(c.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].body), { url: 'http://x/?code=c' });
});
test('settings are read, and saved as a JSON PUT', async () => {
  const { calls, api } = fake();
  await api.getSettings();
  await api.saveSettings({ sex: 'male' });
  assert.deepEqual(calls.map((c) => [c.method || 'GET', c.url]), [['GET', '/api/settings'], ['PUT', '/api/settings']]);
  assert.equal(calls[1].headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[1].body), { sex: 'male' });
});
test('tab reads are plain GETs', async () => {
  const { calls, api } = fake();
  await api.getSleep({ days: 'all' });
  await api.getTraining({ days: 7 });
  await api.getWorkouts({ limit: 10, offset: 20 });
  assert.deepEqual(calls.map((c) => [c.method || 'GET', c.url]),
    [['GET', '/api/sleep?days=all'], ['GET', '/api/training?days=7'], ['GET', '/api/workouts?limit=10&offset=20']]);
});
test('the reads of the later tabs, and the export address', async () => {
  const { calls, api } = fake();
  await api.getHeatmap({ days: 'all' });
  await api.getBody({ days: 7 });
  await api.getDay({ date: '2026-06-01' });
  await api.getHeartRhythm();
  await api.getEcg({ id: 'users/me/a b' });
  assert.deepEqual(calls.map((c) => c.url), ['/api/heatmap?days=all', '/api/body?days=7',
    '/api/day?date=2026-06-01', '/api/heart-rhythm', '/api/heart-rhythm/ecg?id=users%2Fme%2Fa%20b']);
  assert.equal(api.exportUrl({ dataset: 'heart-rate', format: 'csv', from: '', to: '' }),
    '/api/export?dataset=heart-rate&format=csv');
  assert.equal(api.exportUrl({ dataset: 'daily', format: 'json', from: '2026-01-01', to: '2026-02-01' }),
    '/api/export?dataset=daily&format=json&from=2026-01-01&to=2026-02-01');
});
test('the export check reports an error reply and drops a good one unread', async () => {
  const bad = createApi(async () => ({ ok: false, status: 500, json: async () => ({ success: false, message: 'Internal error' }) }));
  assert.deepEqual(await bad.checkExport('/api/export?x'), { success: false, message: 'Internal error' });
  const proxy = createApi(async () => ({ ok: false, status: 502, json: async () => { throw new Error('html'); } }));
  assert.deepEqual(await proxy.checkExport('/x'), { success: false, message: 'HTTP 502' });
  let signal;
  const good = createApi(async (_url, options) => { signal = options.signal; return { ok: true }; });
  assert.deepEqual(await good.checkExport('/x'), { success: true });
  assert.equal(signal.aborted, true);
});
