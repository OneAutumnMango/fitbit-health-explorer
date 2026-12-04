// health-client.js — Google Health API calls and response shaping. The caller
// supplies the access token; OAuth lives in auth.js.
const https = require('https');
const { localDate } = require('../core/dates');
const { addDays } = require('../core/baselines');
const parsers = require('./parsers');

const { civilToISO, isoDate, num } = parsers;
const WEARABLES = 'users/me/dataSourceFamilies/google-wearables';
const MAX_RETRY_WAIT_S = 60;
const REQUEST_DEADLINE_MS = 120000;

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

function request(accessToken, method, apiPath, body, { deadlineMs = REQUEST_DEADLINE_MS } = {}) {
  let deadline;
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
    if (payload) headers['Content-Type'] = 'application/json';
    const req = https.request(
      { hostname: 'health.googleapis.com', path: apiPath, method, headers },
      (res) => {
        let data = '';
        // Decodes a character that is split across chunks.
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        // A connection lost mid-body emits no 'end'.
        const cut = () => reject(new Error('Google connection closed mid-response'));
        res.on('error', cut);
        res.on('close', () => { if (!res.complete) cut(); });
        res.on('end', () => {
          let parsed;
          try { parsed = data ? JSON.parse(data) : {}; }
          catch { return reject(httpError(`Invalid JSON (HTTP ${res.statusCode})`, res.statusCode)); }
          if (res.statusCode >= 400) {
            const error = httpError(parsed.error?.message || `HTTP ${res.statusCode}`, res.statusCode);
            const retryAfter = Number(res.headers['retry-after']);
            if (retryAfter > 0) error.retryAfter = retryAfter;
            reject(error);
          } else {
            resolve(parsed);
          }
        });
      }
    );
    req.on('error', reject);
    // A hung call would otherwise block every later sync.
    req.setTimeout(60000, () => req.destroy(new Error('Google request timed out')));
    // The timeout above only limits silence; this also ends a trickling response.
    deadline = setTimeout(() => {
      const error = new Error('Google request timed out');
      reject(error);
      req.destroy(error);
    }, deadlineMs);
    if (payload) req.write(payload);
    req.end();
  }).finally(() => clearTimeout(deadline));
}

// Retry rate limits, server errors and network failures up to 3 times. Every
// call here only reads, so repeating one is safe.
function withRetry(send, { retries = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  return async (...args) => {
    for (let attempt = 0; ; attempt++) {
      try { return await send(...args); }
      catch (e) {
        const transient = !e.status || e.status === 429 || e.status >= 500;
        if (!transient || attempt >= retries || e.retryAfter > MAX_RETRY_WAIT_S) throw e;
        await sleep(e.retryAfter ? e.retryAfter * 1000 : 1000 * 2 ** attempt);
      }
    }
  };
}
const retryingRequest = withRetry(request);

// list method: GET /v4/users/me/dataTypes/{kebab}/dataPoints
async function listPage(call, dataType, { pageSize = 10, filter, family, pageToken } = {}) {
  let p = `/v4/users/me/dataTypes/${dataType}/dataPoints?pageSize=${pageSize}`;
  if (filter) p += `&filter=${encodeURIComponent(filter)}`;
  if (family) p += `&dataSourceFamily=${encodeURIComponent(family)}`;
  if (pageToken) p += `&pageToken=${encodeURIComponent(pageToken)}`;
  const res = await call('GET', p);
  return { points: res.dataPoints || [], next: res.nextPageToken };
}

// Every page of a list.
async function listAll(call, dataType, options = {}) {
  const all = [];
  let pageToken;
  do {
    const page = await listPage(call, dataType, { ...options, pageToken });
    all.push(...page.points);
    pageToken = page.next;
  } while (pageToken);
  return all;
}

// `field >= from AND field < to`
const between = (field, from, to) => `${field} >= "${from}" AND ${field} < "${to}"`;

// dailyRollUp: POST /v4/users/me/dataTypes/{kebab}/dataPoints:dailyRollUp
async function dailyRollUp(call, dataType, startDate, endDate, windowSizeDays = 1) {
  const body = {
    range: { start: { date: startDate }, end: { date: endDate } },
    windowSizeDays,
  };
  const all = [];
  let pageToken;
  do {
    const res = await call(
      'POST',
      `/v4/users/me/dataTypes/${dataType}/dataPoints:dailyRollUp`,
      pageToken ? { ...body, pageToken } : body,
    );
    all.push(...(res.rollupDataPoints || []));
    pageToken = res.nextPageToken;
  } while (pageToken);
  return all;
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

async function safe(label, promise) {
  try { return { ok: true, value: await promise }; }
  catch (e) {
    log(`metric "${label}" failed: ${e.message}`);
    return { ok: false, error: e.message, status: e.status };
  }
}
const failure = (r) => ({ error: r.error, status: r.status });

// The user's time zone from their account settings, or null.
async function getTimeZone({ accessToken, request: send = retryingRequest }) {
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

// An id of the connected account, or null if Google does not tell.
async function getAccountId({ accessToken, request: send = retryingRequest }) {
  try {
    const identity = await send(accessToken, 'GET', '/v4/users/me/identity');
    return identity.healthUserId || null;
  } catch (e) {
    log(`account identity unavailable: ${e.message}`);
    return null;
  }
}

// Builds the full dashboard for the `days` calendar dates ending local today, or
// for the dates [start, end) when those are given.
async function getDashboard({
  days = 7, start, end, accessToken, timeZone = 'UTC', now = new Date(), request: send = retryingRequest,
}) {
  const call = (method, apiPath, body) => send(accessToken, method, apiPath, body);
  if (!start) {
    const today = localDate(now, timeZone);
    start = addDays(today, -(days - 1));
    end = addDays(today, 1); // range ends are exclusive
  }
  const daily = (type) => listAll(call, type, {
    pageSize: 1000, filter: between(`${type.replaceAll('-', '_')}.date`, start, end),
  });

  const [
    profile, restingHr, hrv, spo2, respRate,
    steps, activeEnergy, heartRate, azm,
    sleep, exercise,
  ] = await Promise.all([
    safe('profile', call('GET', '/v4/users/me/profile')),
    safe('restingHeartRate', daily('daily-resting-heart-rate')),
    safe('hrv', daily('daily-heart-rate-variability')),
    safe('spo2', daily('daily-oxygen-saturation')),
    safe('respiratoryRate', daily('daily-respiratory-rate')),
    safe('steps', dailyRollUpRange(call, 'steps', start, end)),
    safe('activeEnergy', dailyRollUpRange(call, 'active-energy-burned', start, end)),
    safe('heartRate', dailyRollUpRange(call, 'heart-rate', start, end)),
    safe('azm', dailyRollUpRange(call, 'active-zone-minutes', start, end)),
    safe('sleep', listAll(call, 'sleep', { pageSize: 25, filter: between('sleep.interval.civil_end_time', start, end) })),
    safe('exercise', listPage(call, 'exercise', { pageSize: 10 }).then((page) => page.points)),
  ]);

  return {
    meta: { days, generatedAt: now.toISOString() },
    profile: shapeProfile(profile),
    recovery: {
      restingHeartRate: shapeDailySeries(restingHr, 'dailyRestingHeartRate', (v) => Number(v.beatsPerMinute), 'bpm'),
      hrv: shapeDailySeries(hrv, 'dailyHeartRateVariability', (v) => v.averageHeartRateVariabilityMilliseconds, 'ms',
        (v) => ({
          hrvDeepRmssd: num(v.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds),
          hrvEntropy: num(v.entropy),
          nonRemHr: num(v.nonRemHeartRateBeatsPerMinute),
        })),
      spo2: shapeDailySeries(spo2, 'dailyOxygenSaturation', (v) => v.averagePercentage, '%',
        (v) => ({ spo2Low: num(v.lowerBoundPercentage), spo2High: num(v.upperBoundPercentage) })),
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
  if (!r.ok) return failure(r);
  const p = r.value;
  return {
    age: p.age,
    memberSince: isoDate(p.membershipStartDate),
    walkingStrideMm: p.userConfiguredWalkingStrideLengthMm,
    runningStrideMm: p.userConfiguredRunningStrideLengthMm,
  };
}

// The values that are present, as { extra }, or nothing if none is.
function present(values) {
  const known = Object.entries(values).filter(([, value]) => value != null);
  return known.length ? { extra: Object.fromEntries(known) } : {};
}

// daily-* list types: each dataPoint has [key].date + value. `extras` gives a
// point's further values, null where there is none.
function shapeDailySeries(r, key, extract, unit, extras = () => ({})) {
  if (!r.ok) return failure(r);
  const series = r.value
    .map((dp) => {
      const v = dp[key];
      if (!v) return null;
      return { date: isoDate(v.date), value: extract(v), device: dp.dataSource?.device?.displayName, ...present(extras(v)) };
    })
    .filter((x) => x && x.value != null && !Number.isNaN(x.value))
    .sort((a, b) => (a.date < b.date ? 1 : -1)); // newest first
  return { unit, latest: series[0] || null, series };
}

// rollup types: each point has civilStartTime + [key]
function shapeRollupSeries(r, key, extract, unit) {
  if (!r.ok) return failure(r);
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
  if (!r.ok) return failure(r);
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
  if (!r.ok) return failure(r);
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

function shapeSleep(r) {
  if (!r.ok) return failure(r);
  const sessions = r.value.map(parsers.sleepSession).filter(Boolean).sort((a, b) => (a.start < b.start ? 1 : -1));
  return { latest: sessions[0] || null, sessions };
}

function shapeExercise(r) {
  if (!r.ok) return failure(r);
  const workouts = r.value.map(parsers.workout).filter(Boolean).sort((a, b) => (a.start < b.start ? 1 : -1));
  return { workouts };
}

// ---------------------------------------------------------------------------
// Phase 2 data. Each fetcher returns parsed rows or throws.
// ---------------------------------------------------------------------------

function createFetchers(accessToken, { request: send = retryingRequest } = {}) {
  const call = (method, apiPath, body) => send(accessToken, method, apiPath, body);
  const rows = async (parse, type, options) =>
    (await listAll(call, type, options)).map(parse).filter(Boolean);
  const samples = (type, field, from, to) => listAll(call, type, {
    pageSize: 10000, family: WEARABLES, filter: between(field, from, to),
  });
  const dates = (field, from, to) => ({ filter: between(field, from, to) });
  const midnight = (date) => `${date}T00:00:00Z`;

  // Sample fetchers take UTC instants [from, to); the rest take dates [from, to).
  return {
    heartRate: async (from, to) =>
      parsers.heartRateMinutes(await samples('heart-rate', 'heart_rate.sample_time.physical_time', from, to)),
    steps: async (from, to) =>
      parsers.stepMinutes(await samples('steps', 'steps.interval.start_time', from, to)),
    spo2: async (from, to) =>
      (await samples('oxygen-saturation', 'oxygen_saturation.sample_time.physical_time', from, to))
        .map(parsers.spo2Sample).filter(Boolean),
    hrvSamples: async (from, to) =>
      (await samples('heart-rate-variability', 'heart_rate_variability.sample_time.physical_time', from, to))
        .map(parsers.hrvSample).filter(Boolean),

    workouts: (from, to) => rows(parsers.workout, 'exercise',
      { pageSize: 25, ...dates('exercise.interval.civil_start_time', from, to) }),
    body: async (from, to) => {
      const body = (type, parse) => rows(parse, type,
        { pageSize: 1000, ...dates(`${type}.sample_time.physical_time`, midnight(from), midnight(to)) });
      return [...await body('weight', parsers.weight), ...await body('height', parsers.height)];
    },
    skinTemperature: (from, to) => rows(parsers.skinTemperature, 'daily-sleep-temperature-derivations',
      { pageSize: 1000, ...dates('daily_sleep_temperature_derivations.date', from, to) }),
    vo2Max: (from, to) => rows(parsers.deviceVo2, 'daily-vo2-max',
      { pageSize: 1000, ...dates('daily_vo2_max.date', from, to) }),
    bodyFat: async (from, to) =>
      (await dailyRollUpRange(call, 'body-fat', from, to)).map(parsers.bodyFatDay).filter(Boolean),
    respiratorySleep: async (from, to) => {
      const points = await samples('respiratory-rate-sleep-summary',
        'respiratory_rate_sleep_summary.sample_time.physical_time', midnight(from), midnight(to));
      const time = (p) => Date.parse(p.respiratoryRateSleepSummary?.sampleTime?.physicalTime) || 0;
      // Oldest first, so that the latest summary of a date is the one kept.
      const byDate = new Map([...points].sort((a, b) => time(a) - time(b))
        .map(parsers.respiratorySleep).filter(Boolean).map((row) => [row.date, row]));
      return [...byDate.values()];
    },
    hrZones: (from, to) => rows(parsers.hrZones, 'daily-heart-rate-zones',
      { pageSize: 1000, ...dates('daily_heart_rate_zones.date', from, to) }),
    zoneTime: async (from, to) =>
      (await dailyRollUpRange(call, 'time-in-heart-rate-zone', from, to)).map(parsers.zoneTimeDay).filter(Boolean),
    // ECG can only be filtered from a start time.
    ecg: (from) => rows(parsers.ecg, 'electrocardiogram',
      { pageSize: 100, filter: `electrocardiogram.interval.start_time >= "${midnight(from)}"` }),
    irregularRhythm: () => rows(parsers.irregularRhythm, 'irregular-rhythm-notification', { pageSize: 100 }),
    device: async () => parsers.tracker((await call('GET', '/v4/users/me/pairedDevices')).pairedDevices || []),

    totals: async (from, to) => {
      const byDate = new Map();
      const add = async (type, apply) => {
        for (const point of await dailyRollUpRange(call, type, from, to)) {
          const date = civilToISO(point.civilStartTime);
          if (!byDate.has(date)) byDate.set(date, { date });
          apply(byDate.get(date), point);
        }
      };
      // A refused type must not lose the others; only all refused is a failure.
      const refusals = [];
      const refused = [];
      const optional = async (type, apply) => {
        try {
          await add(type, apply);
        } catch (e) {
          if (![400, 403, 404].includes(e.status)) throw e;
          log(`${type} unavailable: ${e.message}`);
          refusals.push(e);
          refused.push(type);
        }
      };
      await optional('distance', (row, p) => {
        if (p.distance) row.distanceM = Math.round(Number(p.distance.millimetersSum) / 1000);
      });
      await optional('total-calories', (row, p) => {
        if (p.totalCalories) row.totalKcal = Math.round(p.totalCalories.kcalSum);
      });
      await optional('sedentary-period', (row, p) => {
        if (p.sedentaryPeriod) row.sedentaryMin = Math.round(parseFloat(p.sedentaryPeriod.durationSum) / 60);
      });
      await optional('active-minutes', (row, p) => {
        const levels = p.activeMinutes?.activeMinutesRollupByActivityLevel;
        if (levels) row.activeMinutes = Object.fromEntries(levels.map((l) => [l.activityLevel, Number(l.activeMinutesSum)]));
      });
      if (refusals.length === 4) throw refusals[0];
      const rows = [...byDate.values()].filter((row) => Object.keys(row).length > 1);
      // The caller is told what is missing, so that it can ask again.
      return refusals.length ? Object.assign(rows, { refused }) : rows;
    },
  };
}

module.exports = {
  getDashboard, getTimeZone, getAccountId, createFetchers, listAll, withRetry, request, SCOPES,
};
