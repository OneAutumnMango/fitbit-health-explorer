// seed.js — 90 days of made-up data for demo mode, ending on the day of `now`.
// The same `now` and zone always give the same data. Nothing lies after `now`.
const { addDays } = require('../core/baselines');
const { localDate, dayBounds } = require('../core/dates');
const { recomputeAll, SCORE_VERSION } = require('../core/scoring');
const { storeDashboard, mergeDaily } = require('../sync/sync');

const DAYS = 90;
const SEED = 20261204;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DEVICE = 'Fitbit Charge 6';
const ECG_HZ = 250;
const ECG_SECONDS = 30;
const ECG_SCALING = 1000; // samples per mV

// mulberry32: a small seeded generator of numbers in [0, 1).
function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const iso = (ms) => new Date(ms).toISOString();
const minuteKey = (ms) => `${iso(ms).slice(0, 16)}Z`;
const secondKey = (ms) => `${iso(ms).slice(0, 19)}Z`;
const floorMinute = (ms) => Math.floor(ms / MINUTE) * MINUTE;
const round1 = (v) => Math.round(v * 10) / 10;
const sum = (values) => values.reduce((a, b) => a + b, 0);

const WORKOUT_KINDS = [
  { type: 'RUNNING', name: 'Run', minutes: 35, hr: 152, metres: 170, cadence: 165, kcal: 11 },
  { type: 'WALKING', name: 'Walk', minutes: 45, hr: 106, metres: 85, cadence: 110, kcal: 5 },
  { type: 'BIKING', name: 'Bike ride', minutes: 55, hr: 134, metres: 360, cadence: 0, kcal: 8 },
  { type: 'STRENGTH_TRAINING', name: 'Strength training', minutes: 40, hr: 118, metres: 0, cadence: 8, kcal: 6 },
];

// Cycles of light, deep, light and REM sleep with short wakes, filling [start, end).
function sleepSession(rand, start, end, nap = false) {
  const timeline = [];
  let at = start;
  const add = (type, minutes) => {
    const length = Math.min(Math.round(minutes), Math.round((end - at) / MINUTE));
    if (length <= 0) return;
    timeline.push({ type, start: iso(at), end: iso(at + length * MINUTE), minutes: length });
    at += length * MINUTE;
  };
  const toSleep = nap ? 3 : 6 + Math.floor(rand() * 14);
  add('AWAKE', toSleep);
  for (let cycle = 0; at < end; cycle++) {
    add('LIGHT', 18 + rand() * 20);
    add('DEEP', Math.max(5, 35 - cycle * 8 + rand() * 12));
    add('LIGHT', 12 + rand() * 18);
    add('REM', 10 + cycle * 6 + rand() * 8);
    if (rand() < 0.6) add('AWAKE', 2 + rand() * 6);
  }
  const stages = {};
  for (const s of timeline) stages[s.type] = (stages[s.type] || 0) + s.minutes;
  return {
    start: iso(start),
    end: iso(end),
    durationMin: Math.round((end - start) / MINUTE),
    asleepMin: (stages.LIGHT || 0) + (stages.DEEP || 0) + (stages.REM || 0),
    toSleepMin: toSleep,
    afterWakeMin: nap ? 0 : Math.floor(rand() * 8),
    stages,
    stageTimeline: timeline,
    type: 'STAGES',
    nap,
    main: !nap,
    device: DEVICE,
  };
}

// A slow swing in recovery that ends on a good day.
const swing = (i) => Math.sin((i - DAYS) / 5 + 0.5);

// The main sleep ending on each date, and now and then a nap. Before today's
// usual wake time, today's night is moved earlier so that it has already ended.
function sleepSessions(rand, days, now) {
  const sessions = [];
  days.forEach(({ start: midnight }, i) => {
    const usualWake = midnight + Math.round((6.4 + rand() * 1.2) * 60) * MINUTE;
    const hours = 6.4 + rand() * 2;
    const length = Math.round((i === days.length - 1 ? 7.9 : hours) * 60) * MINUTE; // a good last night
    const wake = Math.max(midnight, Math.min(usualWake, floorMinute(now)));
    sessions.push(sleepSession(rand, wake - length, wake));
    const nap = midnight + 14 * HOUR;
    if (i % 17 === 9 && nap + HOUR <= now) sessions.push(sleepSession(rand, nap, nap + 35 * MINUTE, true));
  });
  return sessions;
}

// Three or four a week, and one yesterday. Only finished ones, none during sleep.
function plannedWorkouts(rand, days, now, sessions) {
  return days.flatMap(({ start }, i) => {
    const yesterday = i === days.length - 2;
    if (!yesterday && rand() > 0.5) return [];
    const kind = WORKOUT_KINDS[yesterday ? 0 : Math.floor(rand() * WORKOUT_KINDS.length)];
    const from = start + Math.round((17 + rand() * 2) * 60) * MINUTE;
    const minutes = Math.round(kind.minutes * (0.8 + rand() * 0.4));
    const to = from + minutes * MINUTE;
    const slept = sessions.some((s) => from < Date.parse(s.end) && to > Date.parse(s.start));
    return to <= now && !slept ? [{ kind, from, to, minutes }] : [];
  });
}

// Heart rate and steps by minute, SpO2 and HRV during sleep and the day's totals.
function samples(rand, days, now, sessions, workouts, restingHr) {
  const hr = [];
  const steps = [];
  const spo2 = [];
  const hrv = [];
  const asleep = new Map(); // minute -> stage
  for (const session of sessions) {
    for (const stage of session.stageTimeline) {
      for (let at = Date.parse(stage.start); at < Date.parse(stage.end); at += MINUTE) asleep.set(at, stage.type);
    }
  }
  const exercising = new Map();
  for (const w of workouts) {
    for (let at = w.from; at < w.to; at += MINUTE) exercising.set(at, w);
  }
  const totals = days.map(({ start, end }, i) => {
    const day = { steps: 0, distanceM: 0, activeEnergyKcal: 0, azmFat: 0, azmCardio: 0, azmPeak: 0,
      sedentaryMin: 0, activeMinutes: { LIGHT: 0, MODERATE: 0, VIGOROUS: 0 }, bpm: [], minutes: 0 };
    const charging = start + 19 * HOUR + Math.floor(rand() * 90) * MINUTE; // off the wrist
    let walking = 0;
    // Whole minutes up to now. Today always has its first one, or just after
    // midnight there would be no load.
    const until = Math.max(start + 1, Math.min(end, now - MINUTE + 1));
    for (let at = start; at < until; at += MINUTE) {
      const stage = asleep.get(at);
      const workout = exercising.get(at);
      day.minutes++;
      let bpm;
      let count = 0;
      if (stage) {
        bpm = restingHr[i] + (stage === 'AWAKE' ? 8 : stage === 'REM' ? 2 : stage === 'DEEP' ? -5 : -2) + rand() * 4;
        if (at % (5 * MINUTE) === 0) {
          spo2.push({ ts: secondKey(at), value: round1(94.5 + rand() * 4) });
          // No draw from `rand`, so that the other data stays as it was.
          const rmssd = round1(46 + swing(i) * 5 + (stage === 'DEEP' ? 8 : stage === 'REM' ? -6 : 0) + Math.sin(at / (17 * MINUTE)) * 6);
          hrv.push({ ts: secondKey(at), rmssd, sdnn: round1(rmssd * 1.3) });
        }
      } else if (workout) {
        const warm = Math.min(1, (at - workout.from) / (8 * MINUTE) + 0.4);
        bpm = restingHr[i] + (workout.kind.hr - restingHr[i]) * warm + rand() * 12 - 6;
        count = Math.round(workout.kind.cadence * (0.9 + rand() * 0.2));
        day.distanceM += workout.kind.type === 'BIKING' ? 0 : count * 0.9;
        day.activeEnergyKcal += workout.kind.kcal;
      } else {
        if (walking > 0) walking--;
        else if (rand() < 0.025) walking = 2 + Math.floor(rand() * 12);
        count = walking ? 60 + Math.floor(rand() * 55) : rand() < 0.08 ? Math.floor(rand() * 20) : 0;
        bpm = restingHr[i] + 12 + (count > 40 ? 24 : 0) + rand() * 10;
        day.distanceM += count * 0.75;
        day.activeEnergyKcal += count * 0.045;
      }
      if (!stage) {
        if (count > 100 || (workout && bpm > 125)) day.activeMinutes.VIGOROUS++;
        else if (count > 60 || workout) day.activeMinutes.MODERATE++;
        else if (count > 0) day.activeMinutes.LIGHT++;
        else day.sedentaryMin++;
      }
      if (bpm >= 150) day.azmPeak++;
      else if (bpm >= 130) day.azmCardio++;
      else if (bpm >= 110) day.azmFat++;
      if (!stage && !workout && at >= charging && at < charging + 40 * MINUTE) continue;
      const avg = round1(bpm);
      hr.push({ minute: minuteKey(at), avg, min: Math.round(avg - 3), max: Math.round(avg + 4), n: 12 });
      day.bpm.push(avg);
      if (count) {
        steps.push({ minute: minuteKey(at), steps: count });
        day.steps += count;
      }
    }
    return day;
  });
  return { hr, steps, spo2, hrv, totals };
}

// Heart rate zone limits of the demo profile, in bpm.
const HR_ZONES = {
  light: { min: 93, max: 111 }, moderate: { min: 112, max: 130 },
  vigorous: { min: 131, max: 157 }, peak: { min: 158, max: 220 },
};
const zoneMinutes = (bpm) => Object.fromEntries(Object.entries(HR_ZONES).map(([name, { min, max }]) => (
  [name, bpm.filter((v) => Math.round(v) >= min && Math.round(v) <= max).length])));

// The daily values that do not come from sleep sessions.
function dailyRecords(rand, days, totals, restingHr) {
  return days.map(({ date }, i) => {
    const { bpm, minutes, ...day } = totals[i];
    const wave = swing(i);
    const hrv = round1(46 + wave * 5 + (rand() - 0.5) * 8);
    const spo2 = round1(96 + rand() * 1.5);
    const record = {
      date,
      restingHr: Math.round(restingHr[i]),
      hrv,
      hrvDeepRmssd: round1(hrv * (1.05 + rand() * 0.15)),
      hrvEntropy: round1(2.4 + rand() * 0.8),
      nonRemHr: Math.round(restingHr[i] - 2 + rand() * 3),
      spo2,
      spo2Low: round1(spo2 - 1.5 - rand()),
      spo2High: round1(Math.min(100, spo2 + 1 + rand())),
      respiratoryRate: round1(14.5 - wave * 0.4 + rand()),
      skinTempC: round1(33.6 + (rand() - 0.5) * 1.2),
      skinTempBaselineC: 33.6,
      vo2MaxDevice: round1(43 + i / 60 + rand() * 0.6),
      ...day,
      hrZones: HR_ZONES,
      zoneMin: zoneMinutes(bpm),
      distanceM: Math.round(day.distanceM),
      activeEnergyKcal: Math.round(day.activeEnergyKcal),
      totalKcal: Math.round(day.activeEnergyKcal + (1650 * minutes) / 1440),
      azmTotal: day.azmFat + 2 * day.azmCardio + 2 * day.azmPeak,
    };
    const breaths = record.respiratoryRate;
    record.respSleep = { full: breaths, deep: round1(breaths - 0.6), light: round1(breaths + 0.2), rem: round1(breaths + 0.9) };
    if (bpm.length) {
      Object.assign(record, {
        hrAvg: Math.round(sum(bpm) / bpm.length),
        hrMin: Math.round(Math.min(...bpm)),
        hrMax: Math.round(Math.max(...bpm)),
      });
    }
    return record;
  });
}

function workoutRow({ kind, from, minutes }, i) {
  const half = Math.round(minutes / 2);
  return {
    id: `demo-workout-${i}`,
    type: kind.type,
    displayName: kind.name,
    start: iso(from),
    durationMin: minutes,
    activeMin: minutes - 2,
    calories: Math.round(kind.kcal * minutes),
    distanceM: kind.metres ? Math.round(kind.metres * minutes) : null,
    avgHr: kind.hr - 4,
    steps: kind.cadence ? kind.cadence * minutes : null,
    azm: kind.hr > 130 ? Math.round(minutes * 1.5) : half,
    zones: { light: 5, moderate: half, vigorous: minutes - half - 7, peak: 2 },
    device: DEVICE,
  };
}

// A regular synthetic trace: one P, QRS and T bump per beat.
function waveform(rand, bpm) {
  const bump = (t, at, width, height) => height * Math.exp(-(((t - at) / width) ** 2));
  const beat = 60 / bpm;
  return Array.from({ length: ECG_HZ * ECG_SECONDS }, (_, i) => {
    const t = (i / ECG_HZ) % beat;
    const mv = bump(t, 0.16, 0.025, 0.12) + bump(t, 0.28, 0.008, -0.1) + bump(t, 0.3, 0.01, 1.1)
      + bump(t, 0.325, 0.009, -0.22) + bump(t, 0.55, 0.045, 0.3) + (rand() - 0.5) * 0.03;
    return Math.round(mv * ECG_SCALING);
  });
}

// One entry per recording: [days before today, average rate, device result].
function recordings(rand, days, now) {
  return [[1, 64, 'NORMAL_SINUS_RHYTHM'], [24, 71, 'INCONCLUSIVE'], [58, 62, 'NORMAL_SINUS_RHYTHM']]
    .map(([ago, avgHr, result], i) => ({
      id: `demo-ecg-${i}`,
      start: iso(Math.min(days.at(-1 - ago).start + 9 * HOUR, now)),
      avgHr,
      result,
      samplingHz: ECG_HZ,
      scaling: ECG_SCALING,
      waveform: waveform(rand, avgHr),
    }));
}

function seedDemo(store, { now = new Date(), timeZone = 'UTC' } = {}) {
  const rand = generator(SEED);
  const at = now.getTime();
  const today = localDate(now, timeZone);
  const days = Array.from({ length: DAYS }, (_, i) => {
    const date = addDays(today, i + 1 - DAYS);
    const [start, end] = dayBounds(date, timeZone).map(Date.parse);
    return { date, start, end };
  });
  const first = days[0].date;
  const restingHr = days.map((_, i) => 58 - i / 45 - swing(i) * 2 + (rand() - 0.5) * 3);
  const sessions = sleepSessions(rand, days, at);
  const workouts = plannedWorkouts(rand, days, at, sessions);
  const { hr, steps, spo2, hrv, totals } = samples(rand, days, at, sessions, workouts, restingHr);
  const rows = workouts.map(workoutRow);
  // Weighed every third morning, counting back from today.
  const weighed = days.map((day, i) => ({ ...day, i })).filter(({ i }) => (DAYS - 1 - i) % 3 === 0);
  const body = weighed.map(({ start, i }) => ({
    ts: secondKey(Math.min(start + 7.5 * HOUR, at)),
    weightKg: round1(76 - i / 60 + (rand() - 0.5) * 0.8),
    heightCm: i === weighed[0].i ? 176 : null,
  }));
  const fat = days.map(({ date }, i) => ({ date, bodyFatPct: round1(21 - i / 90 + (rand() - 0.5) * 0.7) }));

  store._transaction(() => {
    store.updateSettings({
      timeZone,
      sex: 'female',
      waistCm: 78,
      paFrequency: 3,
      paDuration: 1.5,
      paIntensity: 5,
      profile: { age: 34, memberSince: first, walkingStrideMm: 720, runningStrideMm: 1050 },
      device: DEVICE,
      tracker: { name: 'Charge 6', batteryLevel: 72, batteryStatus: 'HIGH', lastSyncTime: iso(at - 12 * MINUTE) },
      lastExercise: { workouts: rows.slice(-10).reverse() },
      scoreVersion: SCORE_VERSION,
    });
    store.upsertHrMinutes(hr);
    store.upsertStepMinutes(steps);
    store.upsertSpo2(spo2);
    store.upsertHrvSamples(hrv);
    store.upsertWorkouts(rows);
    store.upsertBody(body);
    store.upsertEcg(recordings(rand, days, at));
    mergeDaily(store, dailyRecords(rand, days, totals, restingHr));
    mergeDaily(store, fat);
    storeDashboard(store, { sleep: { sessions } }, { timeZone });
    // Nothing is left to fetch.
    store.setSyncState({
      lastSyncAt: iso(at),
      lastSyncedDate: today,
      backfill: Object.fromEntries(['daily', 'hr', 'steps', 'spo2', 'hrvSample'].map((name) => [name, { cursor: first }])),
    });
  });
  recomputeAll(store);
}

module.exports = { seedDemo };
