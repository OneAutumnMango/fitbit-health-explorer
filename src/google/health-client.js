// health-client.js — Google Health API calls and response shaping. The caller
// supplies the access token; OAuth lives in auth.js.
const https = require('https');
const { localDate } = require('../core/dates');
const { addDays } = require('../core/baselines');

// Read-only scopes covering the metrics this dashboard reads.
const SCOPES = [
  'profile', 'activity_and_fitness', 'sleep', 'health_metrics_and_measurements',
  'settings', 'ecg', 'irn',
].map((name) => `https://www.googleapis.com/auth/googlehealth.${name}.readonly`);

function log(...args) {
  console.log(`[health ${new Date().toISOString()}]`, ...args);
}

// ---------------------------------------------------------------------------
// Raw API
// ---------------------------------------------------------------------------

function httpError(message, status) {
  return Object.assign(new Error(message), { status });
}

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
          catch { return reject(httpError(`Invalid JSON (HTTP ${res.statusCode})`, res.statusCode)); }
          if (res.statusCode >= 400) {
            reject(httpError(parsed.error?.message || `HTTP ${res.statusCode}`, res.statusCode));
          } else {
            resolve(parsed);
          }
        });
      }
    );
    req.on('error', reject);
    // A hung call would otherwise block every later sync.
    req.setTimeout(60000, () => req.destroy(new Error('Google request timed out')));
    if (payload) req.write(payload);
    req.end();
  });
}

// list method: GET /v4/users/me/dataTypes/{kebab}/dataPoints
async function listDataPoints(call, dataType, { pageSize = 10, filter } = {}) {
  let p = `/v4/users/me/dataTypes/${dataType}/dataPoints?pageSize=${pageSize}`;
  if (filter) p += `&filter=${encodeURIComponent(filter)}`;
  const res = await call('GET', p);
  return res.dataPoints || [];
}

// dailyRollUp: POST /v4/users/me/dataTypes/{kebab}/dataPoints:dailyRollUp
async function dailyRollUp(call, dataType, startDate, endDate, windowSizeDays = 1) {
  const body = {
    range: { start: { date: startDate }, end: { date: endDate } },
    windowSizeDays,
  };
  const res = await call(
    'POST',
    `/v4/users/me/dataTypes/${dataType}/dataPoints:dailyRollUp`, body
  );
  return res.rollupDataPoints || [];
}

// Some data types (notably heart-rate) reject dailyRollUp ranges longer than
// ~2 weeks. Split [startDate, endDate) into <=maxDays windows and concatenate so
// callers can request arbitrary ranges (e.g. 30/90-day views, history backfill).
async function dailyRollUpRange(call, dataType, startDate, endDate, maxDays = 14) {
  const all = [];
  let cursor = startDate;
  while (cursor < endDate) {
    let chunkEnd = addDays(cursor, maxDays);
    if (chunkEnd > endDate) chunkEnd = endDate;
    all.push(...await dailyRollUp(call, dataType, toCivilDate(cursor), toCivilDate(chunkEnd)));
    cursor = chunkEnd;
  }
  return all;
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

function toCivilDate(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  return { year, month, day };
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

// The user's time zone from their account settings, or null.
async function getTimeZone({ accessToken, request: send = request }) {
  try {
    const { timeZone } = await send(accessToken, 'GET', '/v4/users/me/settings');
    if (!timeZone) return null;
    localDate(new Date(), timeZone); // throws on an unknown zone
    return timeZone;
  } catch (e) {
    log(`time zone unavailable: ${e.message}`);
    return null;
  }
}

// Builds the full dashboard for the `days` calendar dates ending local today.
async function getDashboard({ days = 7, accessToken, timeZone = 'UTC', now = new Date(), request: send = request }) {
  const call = (method, apiPath, body) => send(accessToken, method, apiPath, body);
  const today = localDate(now, timeZone);
  const start = addDays(today, -(days - 1));
  const end = addDays(today, 1); // roll-up range end is exclusive

  const [
    profile, restingHr, hrv, spo2, respRate,
    steps, activeEnergy, heartRate, azm,
    sleep, exercise,
  ] = await Promise.all([
    safe('profile', call('GET', '/v4/users/me/profile')),
    safe('restingHeartRate', listDataPoints(call, 'daily-resting-heart-rate', { pageSize: days })),
    safe('hrv', listDataPoints(call, 'daily-heart-rate-variability', { pageSize: days })),
    safe('spo2', listDataPoints(call, 'daily-oxygen-saturation', { pageSize: days })),
    safe('respiratoryRate', listDataPoints(call, 'daily-respiratory-rate', { pageSize: days })),
    safe('steps', dailyRollUpRange(call, 'steps', start, end)),
    safe('activeEnergy', dailyRollUpRange(call, 'active-energy-burned', start, end)),
    safe('heartRate', dailyRollUpRange(call, 'heart-rate', start, end)),
    safe('azm', dailyRollUpRange(call, 'active-zone-minutes', start, end)),
    safe('sleep', listDataPoints(call, 'sleep', { pageSize: Math.max(days * 3, 10) })),
    safe('exercise', listDataPoints(call, 'exercise', { pageSize: 10 })),
  ]);

  return {
    meta: { days, generatedAt: now.toISOString() },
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

module.exports = { getDashboard, getTimeZone, request, SCOPES };
