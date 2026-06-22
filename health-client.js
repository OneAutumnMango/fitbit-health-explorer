// health-client.js — Google Health API client for the main process.
// Handles OAuth 2.0 (desktop/loopback flow), token persistence/refresh,
// raw API calls, and building a Whoop-style dashboard from real data.
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const url = require('url');
// `shell` is only needed for the interactive first-login browser open.
// Lazy/guarded so the module can be exercised headlessly in tests.
let shell;
try { ({ shell } = require('electron')); } catch { shell = { openExternal: () => {} }; }
const { OAuth2Client } = require('google-auth-library');

const CREDENTIALS_PATH = path.join(__dirname, 'credentials.json');
const TOKEN_PATH = path.join(__dirname, 'token.json');

// Read-only scopes covering the metrics this dashboard reads.
const SCOPES = [
  'https://www.googleapis.com/auth/googlehealth.profile.readonly',
  'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly',
  'https://www.googleapis.com/auth/googlehealth.sleep.readonly',
  'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly',
];

function log(...args) {
  console.log(`[health ${new Date().toISOString()}]`, ...args);
}

// ---------------------------------------------------------------------------
// OAuth
// ---------------------------------------------------------------------------

function getFreePort() {
  return new Promise((resolve) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function readCredentials() {
  const creds = JSON.parse(fs.readFileSync(CREDENTIALS_PATH));
  // Desktop app credentials are under "installed"; web under "web".
  return creds.installed || creds.web;
}

function loadToken() {
  if (!fs.existsSync(TOKEN_PATH)) return null;
  return JSON.parse(fs.readFileSync(TOKEN_PATH));
}

function saveToken(token) {
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(token, null, 2));
}

function isLoggedIn() {
  return fs.existsSync(TOKEN_PATH);
}

function logout() {
  if (fs.existsSync(TOKEN_PATH)) fs.unlinkSync(TOKEN_PATH);
}

// Returns an authenticated OAuth2Client, refreshing or running consent as needed.
async function getAuthClient() {
  const { client_id, client_secret } = readCredentials();
  const existing = loadToken();

  // For refresh we don't need a redirect server.
  if (existing) {
    const client = new OAuth2Client(client_id, client_secret, 'http://localhost');
    client.setCredentials(existing);
    // google-auth-library auto-refreshes on demand, but refresh proactively if expired.
    if (!existing.expiry_date || existing.expiry_date < Date.now() + 60_000) {
      log('Access token expired/near-expiry, refreshing…');
      const { credentials } = await client.refreshAccessToken();
      saveToken(credentials);
      client.setCredentials(credentials);
    }
    return client;
  }

  // First-time consent via loopback redirect.
  const port = await getFreePort();
  const redirectUri = `http://localhost:${port}`;
  const client = new OAuth2Client(client_id, client_secret, redirectUri);
  const authUrl = client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'select_account consent',
  });
  log('Opening consent screen, redirect port', port);
  const code = await waitForAuthCode(port, authUrl);
  log('Got auth code, exchanging for tokens…');
  const { tokens } = await client.getToken(code);
  saveToken(tokens);
  log('Tokens saved. refresh_token present:', !!tokens.refresh_token);
  client.setCredentials(tokens);
  return client;
}

function waitForAuthCode(port, authUrl) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const q = url.parse(req.url, true).query;
      if (q.code) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><body style="font-family:sans-serif;text-align:center;padding:60px;background:#0f1117;color:#eee">
          <h2>✅ Authentication successful</h2><p>You can close this tab and return to the app.</p></body></html>`);
        server.close();
        resolve(q.code);
      } else if (q.error) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(`<html><body><h2>❌ ${q.error}</h2></body></html>`);
        server.close();
        reject(new Error(q.error));
      }
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => shell.openExternal(authUrl));
  });
}

async function login() {
  const client = await getAuthClient();
  const t = client.credentials;
  return {
    hasRefreshToken: !!t.refresh_token,
    expiresAt: t.expiry_date ? new Date(t.expiry_date).toISOString() : null,
    scopes: (t.scope || '').split(' ').filter(Boolean),
  };
}

// ---------------------------------------------------------------------------
// Raw API
// ---------------------------------------------------------------------------

function request(accessToken, method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
    if (payload) headers['Content-Type'] = 'application/json';
    const req = https.request(
      { hostname: 'health.googleapis.com', path: apiPath, method, headers },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let parsed;
          try { parsed = data ? JSON.parse(data) : {}; }
          catch { return reject(new Error(`Invalid JSON (HTTP ${res.statusCode}): ${data.slice(0, 120)}`)); }
          if (res.statusCode >= 400) {
            reject(new Error(parsed.error?.message || `HTTP ${res.statusCode}`));
          } else {
            resolve(parsed);
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// list method: GET /v4/users/me/dataTypes/{kebab}/dataPoints
async function listDataPoints(accessToken, dataType, { pageSize = 10, filter } = {}) {
  let p = `/v4/users/me/dataTypes/${dataType}/dataPoints?pageSize=${pageSize}`;
  if (filter) p += `&filter=${encodeURIComponent(filter)}`;
  const res = await request(accessToken, 'GET', p);
  return res.dataPoints || [];
}

// dailyRollUp: POST /v4/users/me/dataTypes/{kebab}/dataPoints:dailyRollUp
async function dailyRollUp(accessToken, dataType, startDate, endDate, windowSizeDays = 1) {
  const body = {
    range: { start: { date: startDate }, end: { date: endDate } },
    windowSizeDays,
  };
  const res = await request(
    accessToken, 'POST',
    `/v4/users/me/dataTypes/${dataType}/dataPoints:dailyRollUp`, body
  );
  return res.rollupDataPoints || [];
}

// Some data types (notably heart-rate) reject dailyRollUp ranges longer than
// ~2 weeks. Split [startJs, endJs) into <=maxDays windows and concatenate so
// callers can request arbitrary ranges (e.g. 30/90-day views, history backfill).
async function dailyRollUpRange(accessToken, dataType, startJs, endJs, maxDays = 14) {
  const all = [];
  let cursor = new Date(startJs);
  while (cursor < endJs) {
    let chunkEnd = new Date(cursor.getTime() + maxDays * 86400000);
    if (chunkEnd > endJs) chunkEnd = endJs;
    const pts = await dailyRollUp(accessToken, dataType, toCivilDate(cursor), toCivilDate(chunkEnd));
    all.push(...pts);
    cursor = chunkEnd;
  }
  return all;
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

function toCivilDate(d) {
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
}

function civilToISO(c) {
  if (!c || !c.date) return null;
  const { year, month, day } = c.date;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function dateObjToISO(d) {
  if (!d) return null;
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}

async function safe(label, promise) {
  try { return { ok: true, value: await promise }; }
  catch (e) { log(`metric "${label}" failed: ${e.message}`); return { ok: false, error: e.message }; }
}

// Builds the full dashboard for the last `days` days ending today.
async function getDashboard({ days = 7 } = {}) {
  const client = await getAuthClient();
  const at = client.credentials.access_token;

  const today = new Date();
  const start = new Date(today.getTime() - days * 86400000);

  const [
    profile, restingHr, hrv, spo2, respRate,
    steps, activeEnergy, heartRate, azm,
    sleep, exercise,
  ] = await Promise.all([
    safe('profile', request(at, 'GET', '/v4/users/me/profile')),
    safe('restingHeartRate', listDataPoints(at, 'daily-resting-heart-rate', { pageSize: days })),
    safe('hrv', listDataPoints(at, 'daily-heart-rate-variability', { pageSize: days })),
    safe('spo2', listDataPoints(at, 'daily-oxygen-saturation', { pageSize: days })),
    safe('respiratoryRate', listDataPoints(at, 'daily-respiratory-rate', { pageSize: days })),
    safe('steps', dailyRollUpRange(at, 'steps', start, today)),
    safe('activeEnergy', dailyRollUpRange(at, 'active-energy-burned', start, today)),
    safe('heartRate', dailyRollUpRange(at, 'heart-rate', start, today)),
    safe('azm', dailyRollUpRange(at, 'active-zone-minutes', start, today)),
    safe('sleep', listDataPoints(at, 'sleep', { pageSize: days })),
    safe('exercise', listDataPoints(at, 'exercise', { pageSize: 10 })),
  ]);

  return {
    meta: { days, generatedAt: new Date().toISOString() },
    profile: shapeProfile(profile),
    recovery: {
      restingHeartRate: shapeDailySeries(restingHr, 'dailyRestingHeartRate', (v) => Number(v.beatsPerMinute), 'bpm'),
      hrv: shapeDailySeries(hrv, 'dailyHeartRateVariability', (v) => v.averageHeartRateVariabilityMilliseconds, 'ms'),
      spo2: shapeDailySeries(spo2, 'dailyOxygenSaturation', (v) => v.averagePercentage, '%'),
      respiratoryRate: shapeDailySeries(respRate, 'dailyRespiratoryRate', (v) => v.breathsPerMinute, '/min'),
    },
    activity: {
      steps: shapeRollupSeries(steps, 'steps', (v) => Number(v.countSum), 'steps'),
      activeEnergy: shapeRollupSeries(activeEnergy, 'activeEnergyBurned', (v) => Math.round(v.kcalSum), 'kcal'),
      heartRate: shapeHeartRate(heartRate),
      activeZoneMinutes: shapeAzm(azm),
    },
    sleep: shapeSleep(sleep),
    exercise: shapeExercise(exercise),
  };
}

function shapeProfile(r) {
  if (!r.ok) return { error: r.error };
  const p = r.value;
  return {
    age: p.age,
    memberSince: dateObjToISO(p.membershipStartDate),
    walkingStrideMm: p.userConfiguredWalkingStrideLengthMm,
    runningStrideMm: p.userConfiguredRunningStrideLengthMm,
  };
}

// daily-* list types: each dataPoint has [key].date + value
function shapeDailySeries(r, key, extract, unit) {
  if (!r.ok) return { error: r.error };
  const series = r.value
    .map((dp) => {
      const v = dp[key];
      if (!v) return null;
      return { date: dateObjToISO(v.date), value: extract(v), device: dp.dataSource?.device?.displayName };
    })
    .filter((x) => x && x.value != null && !Number.isNaN(x.value))
    .sort((a, b) => (a.date < b.date ? 1 : -1)); // newest first
  return { unit, latest: series[0] || null, series };
}

// rollup types: each point has civilStartTime + [key]
function shapeRollupSeries(r, key, extract, unit) {
  if (!r.ok) return { error: r.error };
  const series = r.value
    .map((dp) => {
      const v = dp[key];
      if (!v) return null;
      return { date: civilToISO(dp.civilStartTime), value: extract(v) };
    })
    .filter((x) => x && x.value != null && !Number.isNaN(x.value))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  return { unit, latest: series[0] || null, series };
}

function shapeHeartRate(r) {
  if (!r.ok) return { error: r.error };
  const series = r.value
    .map((dp) => {
      const v = dp.heartRate;
      if (!v) return null;
      return {
        date: civilToISO(dp.civilStartTime),
        avg: v.beatsPerMinuteAvg != null ? Math.round(v.beatsPerMinuteAvg) : null,
        min: v.beatsPerMinuteMin,
        max: v.beatsPerMinuteMax,
      };
    })
    .filter(Boolean)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  return { unit: 'bpm', latest: series[0] || null, series };
}

function shapeAzm(r) {
  if (!r.ok) return { error: r.error };
  const series = r.value
    .map((dp) => {
      const v = dp.activeZoneMinutes;
      if (!v) return null;
      const fat = Number(v.sumInFatBurnHeartZone || 0);
      const cardio = Number(v.sumInCardioHeartZone || 0);
      const peak = Number(v.sumInPeakHeartZone || 0);
      // AZM scoring: fat-burn x1, cardio/peak x2 (Fitbit convention)
      const total = fat + 2 * cardio + 2 * peak;
      return { date: civilToISO(dp.civilStartTime), total, fat, cardio, peak };
    })
    .filter(Boolean)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  return { unit: 'min', latest: series[0] || null, series };
}

function durationMinutes(interval) {
  if (!interval?.startTime || !interval?.endTime) return null;
  return Math.round((new Date(interval.endTime) - new Date(interval.startTime)) / 60000);
}

function shapeSleep(r) {
  if (!r.ok) return { error: r.error };
  const sessions = r.value
    .map((dp) => {
      const s = dp.sleep;
      if (!s) return null;
      const totals = {};
      const stageTimeline = (s.stages || [])
        .map((stg) => {
          const minutes = durationMinutes(stg) || 0;
          return {
            type: stg.type,
            start: stg.startTime || null,
            end: stg.endTime || null,
            minutes,
          };
        })
        .filter((stg) => stg.type && stg.minutes > 0)
        .sort((a, b) => ((a.start || '') < (b.start || '') ? -1 : 1));
      for (const stg of stageTimeline) {
        const mins = stg.minutes;
        totals[stg.type] = (totals[stg.type] || 0) + mins;
      }
      const asleep = (totals.DEEP || 0) + (totals.LIGHT || 0) + (totals.REM || 0);
      return {
        start: s.interval?.startTime,
        end: s.interval?.endTime,
        durationMin: durationMinutes(s.interval),
        asleepMin: asleep,
        stages: totals,
        stageTimeline,
        type: s.type,
        device: dp.dataSource?.device?.displayName,
      };
    })
    .filter(Boolean)
    .sort((a, b) => (a.start < b.start ? 1 : -1));
  return { latest: sessions[0] || null, sessions };
}

function shapeExercise(r) {
  if (!r.ok) return { error: r.error };
  const workouts = r.value
    .map((dp) => {
      const e = dp.exercise;
      if (!e) return null;
      return {
        type: e.exerciseType,
        displayName: e.displayName,
        start: e.interval?.startTime,
        durationMin: durationMinutes(e.interval),
        calories: e.metricsSummary?.caloriesKcal,
        avgHr: e.metricsSummary?.averageHeartRateBeatsPerMinute,
        steps: e.metricsSummary?.steps,
        device: dp.dataSource?.device?.displayName,
      };
    })
    .filter(Boolean)
    .sort((a, b) => (a.start < b.start ? 1 : -1));
  return { workouts };
}

module.exports = { login, logout, isLoggedIn, getDashboard, SCOPES };
