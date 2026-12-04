const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');
const { seedDemo } = require('../../src/demo/seed');
const { demoServices } = require('../../src/demo/demo');
const { createServer } = require('../../src/server/server');
const { loadConfig } = require('../../src/server/config');
const { DataStore, TABLES } = require('../../src/store/db');
const { localDate } = require('../../src/core/dates');
const { addDays } = require('../../src/core/baselines');

const ROOT = path.join(__dirname, '../..');
const NOW = new Date('2026-06-15T15:30:00Z');
const BLOCKED = 'Not available in demo mode';
const temp = (t, name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fitbit-${name}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
function seeded(t, now = NOW, timeZone = 'Europe/London') {
  const store = new DataStore({ dir: temp(t, 'seed') }).init();
  t.after(() => store.close());
  seedDemo(store, { now, timeZone });
  return store;
}

test('seedDemo fills every table but irn with 90 days ending today', (t) => {
  const started = performance.now();
  const store = seeded(t);
  assert.ok(performance.now() - started < 15000, 'seeding takes too long');
  for (const table of TABLES) {
    const n = store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    if (table === 'irn') assert.equal(n, 0, table);
    else assert.ok(n > 0, table);
  }
  const daily = store.getAllMetrics();
  assert.equal(daily.length, 90);
  assert.equal(daily[0].date, addDays('2026-06-15', -89));
  assert.equal(daily.at(-1).date, '2026-06-15');
  for (const field of ['restingHr', 'hrv', 'spo2', 'respiratoryRate', 'steps', 'activeEnergyKcal', 'hrAvg', 'hrMin',
    'hrMax', 'azmTotal', 'azmFat', 'azmCardio', 'azmPeak', 'sleepAsleepMin', 'sleepDurationMin', 'sleepToSleepMin',
    'sleepAfterWakeMin', 'sleepStageTimeline', 'hrvDeepRmssd', 'hrvEntropy', 'nonRemHr', 'spo2Low', 'spo2High',
    'skinTempC', 'skinTempBaselineC', 'distanceM', 'totalKcal', 'sedentaryMin', 'activeMinutes', 'vo2MaxDevice',
    'bodyFatPct', 'respSleep', 'hrZones', 'zoneMin']) {
    assert.ok(daily.filter((r) => r[field] != null).length >= 20, field);
    assert.ok(daily.slice(-3).some((r) => r[field] != null), `recent ${field}`);
  }
  const today = store.getScores('2026-06-15');
  for (const key of ['recovery', 'sleep', 'load', 'fitnessAge', 'vo2', 'sri', 'hrvStatus']) {
    assert.notEqual(today[key], null, key);
  }
  const sync = store.getSyncState();
  assert.equal(sync.lastSyncAt, NOW.toISOString());
  assert.equal(store.getSetting('timeZone'), 'Europe/London');
  assert.ok(store.getSetting('tracker').name);
  assert.ok(store.getSetting('lastExercise').workouts.length);
});

test('seeded data has nothing in the future and no atrial fibrillation', (t) => {
  for (const iso of ['2026-06-15T15:30:00Z', '2026-06-15T00:00:20Z', '2026-06-15T02:00:00Z']) {
    const now = new Date(iso);
    const store = seeded(t, now, 'UTC');
    const all = store.exportAll();
    const times = [
      ...all.intradayHr.map((r) => r.minute), ...all.intradaySteps.map((r) => r.minute),
      ...all.intradaySpo2.map((r) => r.ts), ...all.intradayHrv.map((r) => r.ts),
      ...all.sleepSessions.map((s) => s.end),
      ...all.workouts.map((w) => Date.parse(w.start) + w.durationMin * 60000),
      ...all.body.map((r) => r.ts), ...all.ecg.map((e) => e.start),
    ];
    assert.ok(times.every((time) => new Date(time) <= now), iso);
    assert.equal(all.sleepSessions.filter((s) => !s.nap).length, 90, iso); // none replaced another
    assert.equal(all.sleepSessions.at(-1).date, '2026-06-15', iso);
    assert.ok(all.ecg.length && all.ecg.every((e) => e.result !== 'ATRIAL_FIBRILLATION' && e.waveform.length > 1000));
    assert.notEqual(all.scores['2026-06-15'].recovery, null, iso);
  }
});

test('today has heart rate and a load even in its first minute', (t) => {
  for (const iso of ['2026-06-15T00:00:00Z', '2026-06-15T00:00:59Z']) {
    const store = seeded(t, new Date(iso), 'UTC');
    const today = store.exportAll().intradayHr.filter((r) => r.minute >= '2026-06-15');
    assert.deepEqual(today.map((r) => r.minute), ['2026-06-15T00:00Z'], iso);
    assert.notEqual(store.getScores('2026-06-15').load, null, iso);
  }
});

test('the same now gives the same data', (t) => {
  const [a, b] = [seeded(t), seeded(t)].map((store) => {
    const { sync, ...rest } = store.exportAll();
    return rest;
  });
  assert.deepStrictEqual(a, b);
});

test('demoServices uses its own folder, never DATA_DIR, and removes it on close', (t) => {
  const missing = path.join(temp(t, 'data'), 'missing');
  const before = process.env.DATA_DIR;
  process.env.DATA_DIR = missing;
  t.after(() => { if (before === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = before; });
  const { store, auth, scheduler, close } = demoServices();
  t.after(close);
  assert.equal(fs.existsSync(missing), false);
  assert.equal(path.dirname(store.dir), os.tmpdir());
  assert.ok(fs.existsSync(path.join(store.dir, 'health.db')));
  assert.equal(store.dateSpan('daily').last, localDate(new Date(), store.getSetting('timeZone')));
  assert.deepEqual(auth.status(), { hasCredentials: true, connected: true, needsReconnect: false });
  for (const call of ['startUrl', 'handleCallback', 'completeFromUrl', 'getAccessToken', 'disconnect']) {
    assert.throws(() => auth[call](), /demo mode/, call);
  }
  assert.equal(scheduler.status().running, false);
  close();
  assert.equal(fs.existsSync(store.dir), false);
  close(); // twice is harmless
});

function request(port, p, method = 'GET') {
  return new Promise((resolve, reject) => {
    const headers = method === 'GET' ? {} : { 'Content-Type': 'application/json' };
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, text, json: () => JSON.parse(text) }));
    });
    r.on('error', reject);
    r.end(method === 'GET' ? undefined : '{}');
  });
}
const REFUSED = [
  ['/api/sync', 'POST'], ['/api/auth/complete', 'POST'], ['/api/auth/disconnect', 'POST'], ['/api/backup', 'POST'],
  ['/api/auth/start'], ['/api/backup/download'], ['/oauth/callback?code=c&state=s'],
];

test('a demo server refuses what needs Google or backups, and never looks at real backups', async (t) => {
  const services = demoServices();
  t.after(services.close);
  const unused = () => { throw new Error('real backups used'); };
  const server = createServer({
    config: loadConfig({ DEMO: 'true', BACKFILL_START: '2000-01-01', BACKUP_DIR: temp(t, 'backups') }),
    ...services, publicDir: path.join(ROOT, 'public'),
    backups: { list: unused, newest: unused, warning: unused, error: unused, create: unused, hasData: unused },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address();
  const status = (await request(port, '/api/status')).json();
  assert.equal(status.demo, true);
  assert.equal(status.connected, true);
  assert.equal(status.backfill.done, true);
  assert.equal(status.backupError, null);
  for (const [p, method] of REFUSED) {
    assert.deepEqual((await request(port, p, method)).json(), { success: false, message: BLOCKED }, p);
  }
  assert.deepEqual((await request(port, '/api/backup')).json().backups, []);
  assert.ok((await request(port, '/api/export?dataset=daily&format=csv')).text.startsWith('date,'));
  assert.ok((await request(port, '/api/insights')).json().data.dashboard);
});

// Loaded into the server process: reports any use of the protected folders
// through fs, and any outgoing request.
const GUARD = `
const fs = require('fs');
const report = (what) => process.stderr.write('GUARD ' + what + '\\n');
const guarded = process.env.GUARD_DIRS.split(require('path').delimiter);
for (const owner of [fs, fs.promises]) {
  for (const [name, original] of Object.entries(owner)) {
    if (typeof original !== 'function' || /^[A-Z_]/.test(name)) continue;
    const wrapped = function (first, ...rest) {
      if (typeof first === 'string' && guarded.some((dir) => require('path').resolve(first).startsWith(dir))) report(name + ' ' + first);
      return original.call(this, first, ...rest);
    };
    owner[name] = Object.assign(wrapped, original);
  }
}
for (const name of ['http', 'https']) {
  const module = require(name);
  module.request = module.get = () => { report('request'); throw new Error('no network'); };
}
globalThis.fetch = () => { report('fetch'); throw new Error('no network'); };
`;

const freePort = () => new Promise((resolve) => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

// The real server with DEMO=true, beside a data and a backup folder of sentinels.
async function realServer(t, port) {
  const root = temp(t, 'real');
  const [data, backups, tmp] = ['data', 'backups', 'tmp'].map((name) => path.join(root, name));
  for (const dir of [data, backups, tmp]) fs.mkdirSync(dir);
  const files = {
    [path.join(data, 'sentinel')]: 'keep',
    [path.join(data, 'token.json')]: '{"refresh_token":"sentinel"}',
    [path.join(data, 'credentials.json')]: '{"installed":{"client_id":"a","client_secret":"b"}}',
    [path.join(backups, 'health-20200101T000000Z.db.gz')]: 'old backup',
    [path.join(backups, 'sentinel')]: 'keep',
  };
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(file, text);
  fs.mkdirSync(path.join(backups, '.snap-abc123')); // cleanup() would remove it
  const guard = path.join(root, 'guard.js');
  fs.writeFileSync(guard, GUARD);
  const child = spawn(process.execPath, ['-r', guard, 'src/server/server.js'], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH, DEMO: 'true', HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data,
      BACKUP_DIR: backups, TMPDIR: tmp, GUARD_DIRS: [data, backups].join(path.delimiter),
    },
  });
  t.after(() => child.kill('SIGKILL'));
  let output = '';
  let ready;
  const started = new Promise((resolve) => { ready = resolve; });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (c) => { output += c; if (output.includes('Dashboard on')) ready(true); });
  }
  const exited = new Promise((resolve) => child.on('close', (code) => { ready(false); resolve(code); }));
  const untouched = () => {
    assert.doesNotMatch(output, /GUARD/);
    assert.deepEqual(fs.readdirSync(data).sort(), ['credentials.json', 'sentinel', 'token.json']);
    assert.deepEqual(fs.readdirSync(backups).sort(), ['.snap-abc123', 'health-20200101T000000Z.db.gz', 'sentinel']);
    for (const [file, text] of Object.entries(files)) assert.equal(fs.readFileSync(file, 'utf8'), text, file);
  };
  return { child, started, exited, untouched, tmp, output: () => output };
}

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  test(`DEMO=true leaves the data folder alone and cleans up on ${signal}`, { timeout: 60000 }, async (t) => {
    const port = await freePort();
    const server = await realServer(t, port);
    assert.ok(await server.started, server.output());
    assert.equal(fs.readdirSync(server.tmp).length, 1);
    assert.equal((await request(port, '/api/status')).json().demo, true);
    for (const [p, method] of REFUSED) assert.equal((await request(port, p, method)).json().message, BLOCKED, p);
    for (const p of ['/', '/api/backup', '/api/insights', '/api/heart-rhythm', '/api/export?dataset=daily&format=json']) {
      assert.equal((await request(port, p)).status, 200, p);
    }
    server.child.kill(signal);
    assert.equal(await server.exited, 0, server.output());
    assert.deepEqual(fs.readdirSync(server.tmp), []);
    server.untouched();
  });
}

test('DEMO=true cleans up when the port is taken', { timeout: 60000 }, async (t) => {
  const taken = net.createServer();
  await new Promise((r) => taken.listen(0, '127.0.0.1', r));
  t.after(() => taken.close());
  const server = await realServer(t, taken.address().port);
  assert.notEqual(await server.exited, 0);
  assert.match(server.output(), /EADDRINUSE/);
  assert.deepEqual(fs.readdirSync(server.tmp), []);
  server.untouched();
});
