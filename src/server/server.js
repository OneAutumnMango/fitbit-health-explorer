// server.js — HTTP entry point: static page, JSON API and the OAuth callback.
// There is no authentication. Only requests for an allowed Host are served.
// State-changing routes require a JSON content type
// and no CORS headers are sent, so other websites cannot trigger them.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { loadConfig, backupDirWarning, hostName, STATIC_FILES } = require('./config');
const { createScheduler } = require('./scheduler');
const { createBackups, FUTURE_SLACK_MS } = require('./backup');
const { createBackupSchedule } = require('./backup-schedule');
const { getStore } = require('../store/db');
const { createAuth } = require('../google/auth');
const health = require('../google/health-client');
const { runSync, redateSleep } = require('../sync/sync');
const { backfillStep, backfillProgress, backfillTarget } = require('../sync/backfill');
const { localDate } = require('../core/dates');
const queries = require('../core/queries');
const { DATASETS, FORMATS, exportChunks } = require('../core/export');
const { rescoreAll, ensureScoreVersion, SCORE_VERSION } = require('../core/scoring');
const { getCachedInsights, getTrends } = require('../core/insights');
const { demoServices, DEMO_MESSAGE } = require('../demo/demo');

const MAX_BODY_BYTES = 10 * 1024;
const ALL_DAYS = 36500; // days=all
const MAX_HEATMAP_DAYS = 366;
const MAX_WORKOUTS = 200;
const MIN_BACKUP_INTERVAL_MS = 60000; // between backups asked for
// What needs Google or backups, as 'METHOD path'; so does the OAuth callback.
const NOT_IN_DEMO = new Set(['POST /api/sync', 'POST /api/auth/complete', 'POST /api/auth/disconnect',
  'POST /api/backup', 'GET /api/auth/start', 'GET /api/backup/download']);
// Demo mode has no backups, and must not look at the real backup folder.
const NO_BACKUPS = { list: () => [], newest: () => null, warning: () => null, error: () => null };
// The user settings and the values each accepts.
const numberIn = (lo, hi) => (v) => Number.isFinite(v) && v >= lo && v <= hi;
const oneOf = (...values) => (v) => v === null || values.includes(v);
const orNull = (check) => (v) => v === null || check(v);
// Days of the week, 0 (Sunday) to 6, each at most once.
const weekdays = (v) => Array.isArray(v) && new Set(v).size === v.length
  && v.every((day) => Number.isInteger(day) && day >= 0 && day <= 6);
const SETTINGS = {
  sex: oneOf('male', 'female'),
  waistCm: orNull(numberIn(40, 200)),
  paFrequency: oneOf(0, 1, 2, 3),
  paDuration: oneOf(1, 1.5),
  paIntensity: oneOf(0, 5, 10),
  maxHeartRate: orNull(numberIn(100, 230)),
  sleepNeedBaseMinutes: numberIn(240, 720),
  workDays: weekdays,
};
const baseHeaders = (type) => ({
  'Content-Type': `${type}; charset=utf-8`,
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
});
function send(res, status, type, body, headers = {}) {
  res.writeHead(status, { ...baseHeaders(type), ...headers });
  res.end(body);
}
const json = (res, status, value) => send(res, status, 'application/json', JSON.stringify(value));
const fail = (res, status, message, headers) => send(
  res, status, 'application/json', JSON.stringify({ success: false, message }), headers);
const httpError = (status, message, headers) => Object.assign(new Error(message), { status, headers });

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk); // drain the rest
  }
  if (size > MAX_BODY_BYTES) throw httpError(413, 'Request body too large');
  if (!size) return undefined;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw httpError(400, 'Invalid JSON'); }
}

function parseDays(value) {
  if (value === 'all') return ALL_DAYS;
  const days = Math.floor(Number(value));
  return days >= 1 ? Math.min(days, 3650) : 30;
}

// A real calendar date in a range the date helpers handle, else a 400.
function parseDate(value, name) {
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(value || '') && value >= '1970' && value < '3000'
    && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
  if (!ok) throw httpError(400, `${name} must be a date, YYYY-MM-DD`);
  return value;
}

function parseCount(query, name, { fallback, min, max = Number.MAX_SAFE_INTEGER }) {
  const text = query.get(name);
  if (text === null) return fallback;
  const value = Number(text);
  if (!/^\d+$/.test(text) || value < min || value > max) throw httpError(400, `Invalid ${name}`);
  return value;
}

function backupsFor(config, store) {
  const { dir, keep, keepWeekly } = config.backup;
  return createBackups({ store, dir: dir || undefined, keep, keepWeekly });
}

function createServer({ config, store, auth, scheduler, publicDir, backups: given }) {
  const backups = config.demo ? NO_BACKUPS : given || backupsFor(config, store);

  function backfillStatus({ backfilling, backfillError }) {
    const today = localDate(new Date(), config.timeZone || store.getSetting('timeZone') || 'UTC');
    // The made-up history is complete, whatever BACKFILL_START says.
    const target = backfillTarget(store, { today, startDate: config.demo ? null : config.backfillStart });
    return {
      ...backfillProgress(store, { target, today }), running: !!backfilling, error: backfillError || null,
    };
  }

  function userSettings() {
    const all = store.getSettings();
    return Object.fromEntries(Object.keys(SETTINGS).map((key) => [key, all[key]]));
  }

  // All or nothing. Scores depend on every setting, so all are recomputed.
  async function saveSettings(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'Settings must be an object');
    for (const [key, value] of Object.entries(body)) {
      if (!Object.hasOwn(SETTINGS, key)) throw httpError(400, `Unknown setting: ${key}`);
      if (!SETTINGS[key](value)) throw httpError(400, `Invalid value for ${key}`);
    }
    store.updateSettings(body);
    await rescoreAll(store);
    return userSettings();
  }

  const timeZone = () => config.timeZone || store.getSetting('timeZone') || 'UTC';
  const data = (value) => ({ success: true, data: value });
  // The optional day that a view ends on; null means the latest.
  const asOf = (query) => (query.has('date') ? parseDate(query.get('date'), 'date') : null);
  const view = (query) => ({ days: parseDays(query.get('days')), date: asOf(query), timeZone: timeZone() });

  async function exportData(req, res, query) {
    // HTTP/1.0 ends a streamed body by closing, so a cut file would look complete.
    if (req.httpVersion === '1.0') {
      throw httpError(505, 'Exports need HTTP/1.1. Behind nginx, set `proxy_http_version 1.1;`');
    }
    const dataset = query.get('dataset');
    const format = query.get('format');
    if (!DATASETS.includes(dataset)) throw httpError(400, 'Unknown dataset');
    if (!Object.hasOwn(FORMATS, format)) throw httpError(400, 'format must be csv or json');
    const [from, to] = ['from', 'to'].map((key) => (query.get(key) ? parseDate(query.get(key), key) : null));
    if (from && to && from > to) throw httpError(400, 'from is after to');
    const name = [`fitbit-${dataset}`, from, to].filter(Boolean).join('_');
    const chunks = exportChunks(store, { dataset, format, from, to, timeZone: timeZone() });
    // Before the headers, so that an early failure is an ordinary error response.
    const first = await chunks.next();
    res.writeHead(200, {
      ...baseHeaders(FORMATS[format]),
      'Content-Disposition': `attachment; filename="${name}.${format}"`,
    });
    const all = async function* () {
      yield first.value;
      yield* chunks;
    };
    try {
      await pipeline(Readable.from(all()), res);
    } catch (e) {
      // Cut the connection, so that a partial file is not taken as complete.
      req.socket.destroy();
      if (e.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(`[server] export ${dataset}: ${e.message}`);
    }
  }

  // An unreadable folder is reported as an error elsewhere.
  function backupWarning() {
    try { return backups.warning(); }
    catch { return null; }
  }

  let askedAt = -Infinity; // the last backup asked for

  async function makeBackup() {
    if (!backups.hasData()) return { success: false, message: 'There is no data to back up yet' };
    const now = Date.now();
    // Backups on disk count too, so that a restart does not reset the minute.
    let listed = [];
    try { listed = backups.list(); } catch { /* the backup itself will say why */ }
    // After a clock set back, a time far ahead says nothing.
    const last = Math.max(askedAt > now ? -Infinity : askedAt, ...listed.map((b) => b.time).filter((time) => time <= now + FUTURE_SLACK_MS));
    const wait = last - now > MIN_BACKUP_INTERVAL_MS ? 0 : Math.min(MIN_BACKUP_INTERVAL_MS, last + MIN_BACKUP_INTERVAL_MS - now);
    if (wait > 0) {
      const seconds = Math.ceil(wait / 1000);
      throw httpError(429, `A backup was just made or tried; try again in ${seconds} s`, { 'Retry-After': String(seconds) });
    }
    askedAt = now;
    try { return { success: true, ...await backups.create() }; }
    catch (e) { return { success: false, message: e.message }; }
  }

  function listedBackups() {
    const iso = (time) => new Date(time).toISOString();
    let list = [];
    let newest = null;
    let error = backups.error();
    let warning = null;
    try {
      list = backups.list();
      newest = backups.newest();
      warning = backups.warning();
    } catch (e) { error = e.message; }
    return {
      success: true, enabled: !config.demo && config.backup.enabled, newest: newest && iso(newest.time), error, warning,
      backups: list.map(({ file, size, time }) => ({ file, size, createdAt: iso(time) })).reverse(),
    };
  }

  // `file` must equal a listed name; the path is made from the list's own entry.
  async function downloadBackup(res, query) {
    const file = query.get('file');
    const found = file === null ? backups.newest() : backups.list().find((b) => b.file === file);
    // Opened before the headers: retention may delete it meanwhile.
    const handle = found && await fs.promises.open(path.join(backups.dir, found.file), 'r').catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (!handle) throw httpError(404, 'No such backup');
    let size;
    try { ({ size } = await handle.stat()); }
    catch (e) { await handle.close(); throw e; }
    res.writeHead(200, {
      ...baseHeaders('application/gzip'), 'Content-Type': 'application/gzip', 'Content-Length': size,
      'Content-Disposition': `attachment; filename="${found.file}"`,
    });
    // A cut download is short of Content-Length, so it is not taken as complete.
    await pipeline(handle.createReadStream(), res).catch((e) => {
      res.destroy();
      if (e.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(`[server] backup download: ${e.message}`);
    });
  }

  const gets = {
    '/api/backup': listedBackups,
    '/api/day': (query) => data(queries.dayView(store, {
      date: parseDate(query.get('date'), 'date'), timeZone: timeZone(),
    })),
    '/api/sleep': (query) => data(queries.sleepView(store, view(query))),
    '/api/heatmap': (query) => {
      const { days, ...rest } = view(query);
      return data(queries.heatmapView(store, { ...rest, days: Math.min(days, MAX_HEATMAP_DAYS) }));
    },
    '/api/body': (query) => data(queries.bodyView(store, view(query))),
    '/api/training': (query) => data(queries.trainingView(store, view(query))),
    '/api/long-term': (query) => data(queries.longTermView(store, { date: asOf(query), timeZone: timeZone() })),
    '/api/workouts': (query) => data(queries.workoutsView(store, {
      limit: parseCount(query, 'limit', { fallback: 50, min: 1, max: MAX_WORKOUTS }),
      offset: parseCount(query, 'offset', { fallback: 0, min: 0 }),
      date: asOf(query),
      timeZone: timeZone(),
    })),
    '/api/heart-rhythm': () => data(queries.heartRhythmView(store)),
    '/api/heart-rhythm/ecg': (query) => {
      const id = query.get('id');
      if (!id) throw httpError(400, 'id is required');
      const ecg = queries.ecgView(store, id);
      if (!ecg) throw httpError(404, 'Unknown ECG');
      return data(ecg);
    },
    '/api/settings': userSettings,
    '/api/status': () => {
      const state = scheduler.status();
      const { running, lastError, lastFailed } = state;
      return {
        ...(config.demo && { demo: true }), ...auth.status(), running, lastSyncAt: store.getSyncState().lastSyncAt, lastError, failed: lastFailed,
        backfill: backfillStatus(state), tracker: store.getSetting('tracker') ?? null,
        backupError: backups.error(), backupWarning: backupWarning(),
      };
    },
    '/api/insights': (query) => data(getCachedInsights(store, view(query))),
    '/api/trends': (query) => data(getTrends(store, view(query))),
    '/api/auth/start': () => {
      try { return { success: true, url: auth.startUrl() }; }
      catch (e) { return { success: false, message: e.message }; }
    },
  };

  const posts = {
    '/api/backup': makeBackup,
    '/api/sync': async () => {
      const { connected, needsReconnect } = auth.status();
      if (!connected || needsReconnect) return { success: false, message: 'Not connected to Google' };
      await scheduler.runNow();
      const { lastError } = scheduler.status();
      return lastError ? { success: false, message: lastError } : { success: true };
    },
    '/api/auth/complete': async (body) => {
      try { await auth.completeFromUrl(body.url); }
      catch (e) { return { success: false, message: e.message }; }
      scheduler.runNow();
      return { success: true };
    },
    '/api/auth/disconnect': async () => {
      auth.disconnect();
      return { success: true };
    },
  };

  const puts = { '/api/settings': saveSettings };

  async function callback(res, query) {
    try {
      await auth.handleCallback({ code: query.get('code'), state: query.get('state') });
    } catch (e) {
      console.error(`[auth] sign-in failed: ${e.message}`);
      return send(res, 400, 'text/plain', 'Google sign-in failed. Go back to the dashboard and start Connect again.');
    }
    scheduler.runNow();
    return send(res, 302, 'text/plain', '', { Location: '/' });
  }

  async function route(req, res) {
    if (!config.allowedHosts.has(hostName(req.headers.host))) {
      return fail(res, 403, 'Host not allowed. To reach the dashboard by this name, add it to ALLOWED_HOSTS.');
    }
    const [pathname, ...rest] = req.url.split('?');
    const query = new URLSearchParams(rest.join('?'));

    if (config.demo && (NOT_IN_DEMO.has(`${req.method} ${pathname}`)
      || (req.method === 'GET' && pathname === config.callbackPath))) {
      return fail(res, 403, DEMO_MESSAGE);
    }

    if (req.method === 'GET') {
      if (pathname === config.callbackPath) return callback(res, query);
      if (pathname === '/api/export') return exportData(req, res, query);
      if (pathname === '/api/backup/download') return downloadBackup(res, query);
      if (Object.hasOwn(gets, pathname)) return json(res, 200, gets[pathname](query));
      const file = STATIC_FILES.get(pathname);
      if (file) {
        const full = path.join(publicDir, file[0]);
        if (fs.existsSync(full)) return send(res, 200, file[1], fs.readFileSync(full));
      }
    }
    const writes = { POST: posts, PUT: puts }[req.method];
    if (writes && Object.hasOwn(writes, pathname)) {
      const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/json') return fail(res, 415, 'Content-Type must be application/json');
      const body = await readJson(req);
      // The POST routes read fields of the body, so they get an object.
      return json(res, 200, await writes[pathname](req.method === 'POST' ? body || {} : body));
    }
    return fail(res, 404, 'Not found');
  }

  return http.createServer((req, res) => {
    route(req, res).catch((e) => {
      if (!e.status) console.error(`[server] ${req.method} ${req.url.split('?')[0]}: ${e.message}`);
      if (res.headersSent) return res.end();
      return fail(res, e.status || 500, e.status ? e.message : 'Internal error', e.headers);
    });
  });
}

function main() {
  let config;
  try { config = loadConfig(); }
  catch (e) { console.error(e.message); process.exit(1); }
  // Before anything opens or creates the data folder.
  if (config.demo) return startDemo(config);

  const store = getStore({ dir: config.dataDir });
  // Sleep stored before a time zone change used to keep its old date.
  const zone = config.timeZone || store.getSetting('timeZone');
  if (zone && store.getSetting('scoreVersion') !== SCORE_VERSION) redateSleep(store, zone);
  const auth = createAuth({
    dataDir: config.dataDir, redirectUri: config.redirectUri, googleClient: config.googleClient,
  });
  const scheduler = createScheduler({
    intervalMs: config.syncIntervalMs,
    stepDelayMs: config.stepDelayMs,
    run: async () => {
      const { connected, needsReconnect } = auth.status();
      if (!connected || needsReconnect) return undefined;
      return runSync({ store, accessToken: await auth.getAccessToken(), health, timeZone: config.timeZone });
    },
    step: async () => {
      const { connected, needsReconnect } = auth.status();
      if (!connected || needsReconnect) return { remaining: false, idle: true };
      return backfillStep({
        store, accessToken: await auth.getAccessToken(), health,
        timeZone: config.timeZone, startDate: config.backfillStart,
      });
    },
  });

  const backups = backupsFor(config, store);
  backups.cleanup(); // nothing else is writing there yet
  const outside = backupDirWarning(config);
  if (outside) console.warn(`[backup] ${outside}`);
  const nightly = config.backup.enabled ? createBackupSchedule({
    backups, time: config.backup.time,
    timeZone: () => config.timeZone || store.getSetting('timeZone') || 'UTC',
  }) : null;

  const publicDir = path.join(__dirname, '../../public');
  createServer({ config, store, auth, scheduler, publicDir, backups }).listen(config.port, config.host, () => {
    console.log(`Dashboard on http://${config.host}:${config.port}`);
    if (!auth.status().hasCredentials) console.log(`Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or add credentials.json to ${path.resolve(config.dataDir)}`);
    // In the background: the page is served meanwhile.
    ensureScoreVersion(store).then(
      (done) => { if (done) console.log('Scores recomputed with the current formulas'); },
      (e) => console.error(`[scores] ${e.message}`),
    );
    scheduler.start();
    if (nightly) nightly.start();
    else console.log('Nightly backups are off (BACKUP_ENABLED=false)');
  });
  // As PID 1 in a container, Node ignores these unless handled.
  // A backup cut off here leaves only a temp folder, removed by a later one.
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { nightly?.stop(); process.exit(0); });
}

// Made-up data in a temporary folder, removed when the process ends. Nothing here
// touches the data or backup folders, reads credentials or calls Google.
function startDemo(config) {
  let services;
  process.on('exit', () => services?.close());
  // Registered first: a signal during seeding then waits for it to finish.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(0));
  services = demoServices({ timeZone: config.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' });
  const publicDir = path.join(__dirname, '../../public');
  createServer({ config, ...services, publicDir }).listen(config.port, config.host, () => {
    console.log(`Dashboard on http://${config.host}:${config.port} (demo mode: made-up data)`);
  });
}

if (require.main === module) main();

module.exports = { createServer };
