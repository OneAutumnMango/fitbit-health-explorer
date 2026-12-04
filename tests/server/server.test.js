const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { createServer } = require('../../src/server/server');
const { loadConfig } = require('../../src/server/config');
const { DataStore } = require('../../src/store/db');

const PUBLIC = path.join(__dirname, '../../public');

async function start(t, { auth = {}, scheduler = {}, env = {} } = {}) {
  const store = new DataStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-srv-')) }).init();
  const calls = [];
  const fakeAuth = {
    status: () => ({ hasCredentials: true, connected: true, needsReconnect: false }),
    startUrl: () => 'https://accounts.example/consent',
    handleCallback: async (q) => { calls.push(['callback', q]); },
    completeFromUrl: async (url) => { calls.push(['complete', url]); },
    disconnect: () => { calls.push(['disconnect']); },
    ...auth,
  };
  const fakeScheduler = {
    runNow: () => { calls.push(['run']); return Promise.resolve(); },
    status: () => ({ running: false, lastError: null, lastFailed: [] }),
    ...scheduler,
  };
  const server = createServer({ config: loadConfig(env), store, auth: fakeAuth, scheduler: fakeScheduler, publicDir: PUBLIC });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const { port } = server.address();
  // http.request keeps the path as written (fetch would normalise "..").
  const req = (p, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
    });
    r.on('error', reject);
    r.end(body);
  });
  const post = (p, body = '', type = 'application/json') =>
    req(p, { method: 'POST', headers: type ? { 'Content-Type': type } : {}, body });
  return { req, post, calls, store };
}
const POSTS = ['/api/sync', '/api/auth/complete', '/api/auth/disconnect'];

test('POST routes require JSON and do nothing otherwise', async (t) => {
  const { post, calls } = await start(t);
  for (const p of POSTS) {
    for (const type of [null, 'text/plain', 'application/x-www-form-urlencoded', 'text/plain;application/json']) {
      assert.equal((await post(p, '{}', type)).status, 415, `${p} ${type}`);
    }
  }
  assert.deepEqual(calls, []);
});
test('no response allows cross-origin reads', async (t) => {
  const { req, post } = await start(t);
  const responses = [await req('/'), await req('/api/status'), await post('/api/sync'),
    await req('/api/status', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } })];
  for (const r of responses) assert.equal(r.headers['access-control-allow-origin'], undefined);
});
test('serves only the listed static files', async (t) => {
  const { req } = await start(t);
  const home = await req('/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-type'], /text\/html/);
  assert.equal((await req('/styles.css')).status, 200);
  for (const p of ['/../src/store/db.js', '/%2e%2e/src/google/auth.js', '/data/token.json', '/token.json', '/constructor', '//x']) {
    assert.equal((await req(p)).status, 404, p);
  }
});
test('status, insights and trends', async (t) => {
  const { req, store } = await start(t, { env: { BACKFILL_START: '2024-01-01' } });
  assert.deepEqual((await req('/api/status')).json(), {
    hasCredentials: true, connected: true, needsReconnect: false,
    running: false, lastSyncAt: null, lastError: null, failed: [],
    backfill: { done: false, oldest: null, target: '2024-01-01', running: false, error: null },
    tracker: null, backupError: null, backupWarning: null,
  });
  assert.deepEqual((await req('/api/insights')).json(), { success: true, data: null });
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  // Reading never computes scores.
  assert.equal((await req('/api/insights?days=7')).json().data.scores.date, null);
  const days = async (q) => (await req(`/api/trends${q}`)).json().data.range.days;
  assert.equal(await days('?days=abc'), 30);
  assert.equal(await days('?days=0'), 30);
  assert.equal(await days('?days=100000'), 3650);
  assert.equal(await days('?days=7'), 7);
});
test('callback success redirects and starts a sync without waiting', async (t) => {
  const { req, calls } = await start(t, { scheduler: { runNow: () => { calls.push(['run']); return new Promise(() => {}); } } });
  const r = await req('/oauth/callback?code=c&state=s');
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, '/');
  assert.deepEqual(calls, [['callback', { code: 'c', state: 's' }], ['run']]);
});
test('callback failure is a text page that does not echo the query', async (t) => {
  const { req } = await start(t, { auth: { handleCallback: async () => { throw new Error('bad <secretcode>'); } } });
  const r = await req('/oauth/callback?code=secretcode&state=<script>');
  assert.equal(r.status, 400);
  assert.match(r.headers['content-type'], /text\/plain/);
  assert.doesNotMatch(r.text, /secretcode|script/);
});
test('custom callback path is routed', async (t) => {
  const { req } = await start(t, { env: { OAUTH_REDIRECT_URI: 'https://example.com/callback' } });
  assert.equal((await req('/callback?code=c&state=s')).status, 302);
});
test('auth routes', async (t) => {
  const { req, post, calls } = await start(t);
  assert.deepEqual((await req('/api/auth/start')).json(), { success: true, url: 'https://accounts.example/consent' });
  assert.equal((await post('/api/auth/complete', '{"url":"http://x/?code=c"}')).json().success, true);
  assert.equal((await post('/api/auth/disconnect')).json().success, true);
  assert.deepEqual(calls, [['complete', 'http://x/?code=c'], ['run'], ['disconnect']]);
});
test('auth failures come back as messages', async (t) => {
  const fail = () => { throw new Error('Add credentials.json to the data folder'); };
  const { req, post } = await start(t, { auth: { startUrl: fail, completeFromUrl: async () => fail() } });
  for (const r of [await req('/api/auth/start'), await post('/api/auth/complete', '{}')]) {
    assert.deepEqual(r.json(), { success: false, message: 'Add credentials.json to the data folder' });
  }
});
test('large and invalid bodies are refused', async (t) => {
  const { post, calls } = await start(t);
  assert.equal((await post('/api/auth/complete', JSON.stringify({ url: 'x'.repeat(11000) }))).status, 413);
  assert.equal((await post('/api/auth/complete', '{nope')).status, 400);
  assert.deepEqual(calls, []);
});
test('sync refuses when disconnected or expired, and reports a failed run', async (t) => {
  for (const status of [{ connected: false }, { connected: true, needsReconnect: true }]) {
    const s = await start(t, { auth: { status: () => status } });
    assert.equal((await s.post('/api/sync')).json().success, false);
    assert.deepEqual(s.calls, []);
  }
  const ok = await start(t);
  assert.deepEqual((await ok.post('/api/sync')).json(), { success: true });
  const bad = await start(t, { scheduler: { status: () => ({ running: false, lastError: 'boom', lastFailed: [] }) } });
  assert.deepEqual((await bad.post('/api/sync')).json(), { success: false, message: 'boom' });
});
test('an internal error is a 500 and the server keeps serving', async (t) => {
  let broken = true;
  const { req } = await start(t, { auth: { status: () => {
    if (broken) { broken = false; throw new Error('kaput /secret/path'); }
    return { connected: true };
  } } });
  const r = await req('/api/status');
  assert.equal(r.status, 500);
  assert.equal(r.json().success, false);
  assert.doesNotMatch(r.text, /secret/);
  assert.equal((await req('/api/status')).status, 200);
});
test('status reports backfill and the tracker', async (t) => {
  const { req, store } = await start(t, {
    scheduler: { status: () => ({ running: false, lastError: null, lastFailed: [], backfilling: true, backfillError: 'boom' }) },
  });
  store.setSetting('profile', { memberSince: '2020-03-04' });
  store.setSetting('tracker', { name: 'Charge 6', batteryLevel: 80 });
  const status = (await req('/api/status')).json();
  assert.deepEqual(status.backfill, { done: false, oldest: null, target: '2020-03-04', running: true, error: 'boom' });
  assert.deepEqual(status.tracker, { name: 'Charge 6', batteryLevel: 80 });
});

const DEFAULTS = {
  sex: null, waistCm: null, paFrequency: null, paDuration: null, paIntensity: null,
  maxHeartRate: null, sleepNeedBaseMinutes: 480, workDays: [1, 2, 3, 4, 5],
};
const putter = (req) => (body, type = 'application/json') =>
  req('/api/settings', { method: 'PUT', headers: type ? { 'Content-Type': type } : {}, body });

test('settings are read, saved and rescore everything', async (t) => {
  const { req, store } = await start(t);
  const put = putter(req);
  store.upsertDailyMetric('2026-06-22', { restingHr: 60, sleepAsleepMin: 400 });
  assert.deepEqual((await req('/api/settings')).json(), DEFAULTS);
  const patch = { sex: 'female', waistCm: 80, paFrequency: 0, paDuration: 1, paIntensity: 10, maxHeartRate: 190, sleepNeedBaseMinutes: 400, workDays: [0, 6] };
  const r = await put(JSON.stringify(patch));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json(), patch);
  assert.deepEqual((await req('/api/settings')).json(), patch);
  assert.equal(store.getScores('2026-06-22').sleep, 100);
  assert.deepEqual((await put('{"sex":null,"waistCm":null}')).json(), { ...patch, sex: null, waistCm: null });
});

test('bad settings are rejected and nothing is saved', async (t) => {
  const { req, store } = await start(t);
  const put = putter(req);
  const bad = [
    { sex: 'other' }, { waistCm: 39 }, { waistCm: 201 }, { waistCm: '80' }, { paFrequency: 4 }, { paDuration: 2 },
    { paIntensity: 1 }, { maxHeartRate: 99 }, { maxHeartRate: 231 }, { sleepNeedBaseMinutes: 239 },
    { sleepNeedBaseMinutes: 721 }, { sleepNeedBaseMinutes: null }, { profile: {} }, { constructor: 1 }, [], 5, 'x',
  ];
  for (const value of bad) {
    const body = Array.isArray(value) || typeof value !== 'object' ? value : { sex: 'male', ...value };
    assert.equal((await put(JSON.stringify(body))).status, 400, JSON.stringify(body));
  }
  assert.equal((await put('{nope')).status, 400);
  assert.equal((await put('{"sex":"male"}', 'text/plain')).status, 415);
  assert.equal((await put(JSON.stringify({ sex: 'x'.repeat(11000) }))).status, 413);
  assert.deepEqual((await req('/api/settings')).json(), DEFAULTS);
  assert.equal(store.getSetting('profile'), undefined);
});

test('work days are saved, none included, and bad ones change nothing', async (t) => {
  const { req } = await start(t);
  const put = putter(req);
  const saved = async () => (await req('/api/settings')).json().workDays;
  assert.deepEqual(await saved(), [1, 2, 3, 4, 5]);
  for (const workDays of [[], [0, 6]]) {
    assert.equal((await put(JSON.stringify({ workDays }))).status, 200);
    assert.deepEqual(await saved(), workDays);
  }
  for (const workDays of [[7], [-1], [1, 1], [1.5], ['1'], '1', null]) {
    assert.equal((await put(JSON.stringify({ workDays }))).status, 400, JSON.stringify(workDays));
    assert.deepEqual(await saved(), [0, 6]);
  }
});

test('a settings body that is not an object is refused without rescoring', async (t) => {
  const { req, store } = await start(t);
  const put = putter(req);
  store.upsertDailyMetric('2026-06-22', { steps: 1 });
  for (const body of ['null', '0', 'false', '""', '5', '[]', '']) assert.equal((await put(body)).status, 400, body);
  assert.equal(store.getScores('2026-06-22'), null);
});

test('serves the info content', async (t) => {
  const { req } = await start(t);
  const r = await req('/info-content.js');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /javascript/);
});
test('every script and stylesheet of the page is served', async (t) => {
  const { req } = await start(t);
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const files = [...html.matchAll(/(?:src|href)="([^"#:]+\.(?:js|css))"/g)].map((m) => m[1]);
  const tabs = ['home', 'sleep', 'rhythm', 'recovery', 'training', 'activity', 'day', 'body', 'trends', 'info'];
  for (const name of ['charts.js', ...tabs.map((id) => `tabs/${id}.js`)]) {
    assert.ok(files.includes(name), `${name} is on the page`);
  }
  for (const name of files) {
    const r = await req('/' + name);
    assert.equal(r.status, 200, name);
    assert.match(r.headers['content-type'], name.endsWith('.css') ? /text\/css/ : /text\/javascript/, name);
  }
  assert.equal((await req('/tabs/')).status, 404);
  assert.equal((await req('/tabs/../api.js')).status, 404);
});

test('only local and configured Host headers are served', async (t) => {
  const { req, calls } = await start(t, {
    env: { OAUTH_REDIRECT_URI: 'https://health.example.com/oauth/callback', ALLOWED_HOSTS: ' NAS.local , 192.168.1.5:8080,::2' },
  });
  const status = async (host) => (await req('/api/status', { headers: { Host: host } })).status;
  for (const host of ['localhost', 'localhost:8080', 'LocalHost:1', '127.0.0.1:8080', '[::1]', '[::1]:9',
    'health.example.com', 'nas.local:8080', '192.168.1.5', '[::2]:8080']) {
    assert.equal(await status(host), 200, host);
  }
  for (const host of ['evil.example', 'localhost.evil.example:8080', 'evil.example@localhost', '192.168.1.6']) {
    assert.equal(await status(host), 403, host);
  }
  const refused = await req('/api/auth/disconnect', {
    method: 'POST', headers: { Host: 'evil.example', 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(refused.status, 403);
  assert.match(refused.json().message, /ALLOWED_HOSTS/);
  assert.deepEqual(calls, []);
});

test('backups: make, list, download and one a minute', async (t) => {
  const { req, post, store } = await start(t);
  assert.deepEqual((await req('/api/backup')).json(), { success: true, enabled: true, newest: null, error: null, warning: null, backups: [] });
  assert.equal((await req('/api/backup/download')).status, 404);
  assert.deepEqual((await post('/api/backup', '{}')).json(), { success: false, message: 'There is no data to back up yet' });
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  assert.equal((await post('/api/backup', '{}', 'text/plain')).status, 415);
  // The refused attempt with no data does not start the minute.
  const made = (await post('/api/backup', '{}')).json();
  assert.equal(made.success, true);
  assert.match(made.file, /^health-\d{8}T\d{6}Z\.db\.gz$/);
  const again = await post('/api/backup', '{}');
  assert.equal(again.status, 429);
  assert.ok(Number(again.headers['retry-after']) >= 1 && Number(again.headers['retry-after']) <= 60);
  assert.equal(again.json().success, false);
  const list = (await req('/api/backup')).json();
  assert.deepEqual(list.backups.map((b) => [b.file, b.size]), [[made.file, made.size]]);
  assert.equal(list.newest, list.backups[0].createdAt);
  for (const p of ['/api/backup/download', `/api/backup/download?file=${made.file}`]) {
    const got = await req(p);
    assert.equal(got.status, 200);
    assert.equal(got.headers['content-type'], 'application/gzip');
    assert.equal(got.headers['content-disposition'], `attachment; filename="${made.file}"`);
    assert.equal(Number(got.headers['content-length']), made.size);
  }
  for (const file of ['', '../health.db', `..%2F${made.file}`, `./${made.file}`, 'health.db', 'health-20000101T000000Z.db.gz']) {
    assert.equal((await req(`/api/backup/download?file=${file}`)).status, 404, file);
  }
  assert.equal((await req('/api/backup', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await req('/api/backup/download', { headers: { Host: 'evil.example' } })).status, 403);
});
test('backups: a failure shows in the status and the list', async (t) => {
  const blocker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-srv-')), 'file');
  fs.writeFileSync(blocker, '');
  const { req, post, store } = await start(t, { env: { BACKUP_DIR: path.join(blocker, 'x'), BACKUP_ENABLED: 'false' } });
  t.mock.method(console, 'error', () => {});
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  const failed = (await post('/api/backup', '{}')).json();
  assert.equal(failed.success, false);
  assert.match(failed.message, /ENOTDIR/);
  assert.match((await req('/api/status')).json().backupError, /ENOTDIR/);
  const list = (await req('/api/backup')).json();
  assert.equal(list.enabled, false);
  assert.match(list.error, /ENOTDIR/);
});
test('backups: a clock set back does not lock out manual backups', async (t) => {
  const { post, store } = await start(t);
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  let now = Date.parse('2026-06-24T12:00:00Z');
  t.mock.method(Date, 'now', () => now);
  assert.equal((await post('/api/backup', '{}')).json().success, true);
  now -= 86400000;
  assert.equal((await post('/api/backup', '{}')).status, 200);
});
test('backups: a shrunken one is warned about', async (t) => {
  const { req, store } = await start(t);
  const dir = path.join(store.dir, 'backups');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'health-20260101T000000Z.db.gz'), 'x'.repeat(1000));
  fs.writeFileSync(path.join(dir, 'health-20260102T000000Z.db.gz'), 'x');
  assert.match((await req('/api/status')).json().backupWarning, /much smaller/);
  assert.match((await req('/api/backup')).json().warning, /much smaller/);
});
