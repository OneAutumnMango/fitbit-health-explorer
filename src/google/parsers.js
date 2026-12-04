// parsers.js — pure shaping of Google Health data points into stored rows.

function isoDate(d) {
  if (!d) return null;
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}
const civilToISO = (civil) => (civil?.date ? isoDate(civil.date) : null);
const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const minuteOf = (instant) => `${new Date(instant).toISOString().slice(0, 16)}Z`;

function durationMinutes(interval) {
  if (!interval?.startTime || !interval?.endTime) return null;
  return Math.round((new Date(interval.endTime) - new Date(interval.startTime)) / 60000);
}

// Raw samples -> one row per minute with average, lowest and highest.
function heartRateMinutes(points) {
  const minutes = new Map();
  for (const point of points) {
    const time = point.heartRate?.sampleTime?.physicalTime;
    const bpm = num(point.heartRate?.beatsPerMinute);
    if (!time || bpm == null) continue;
    const key = minuteOf(time);
    const m = minutes.get(key) || { sum: 0, min: bpm, max: bpm, n: 0 };
    m.sum += bpm;
    m.min = Math.min(m.min, bpm);
    m.max = Math.max(m.max, bpm);
    m.n += 1;
    minutes.set(key, m);
  }
  return [...minutes].sort(([a], [b]) => (a < b ? -1 : 1)).map(([minute, m]) => ({
    minute, avg: Math.round((m.sum / m.n) * 10) / 10, min: m.min, max: m.max, n: m.n,
  }));
}

function stepMinutes(points) {
  const minutes = new Map();
  for (const point of points) {
    const time = point.steps?.interval?.startTime;
    const count = num(point.steps?.count);
    if (!time || count == null) continue;
    const key = minuteOf(time);
    minutes.set(key, (minutes.get(key) || 0) + count);
  }
  return [...minutes].sort(([a], [b]) => (a < b ? -1 : 1)).map(([minute, steps]) => ({ minute, steps }));
}

function spo2Sample(point) {
  const ts = point.oxygenSaturation?.sampleTime?.physicalTime;
  const value = num(point.oxygenSaturation?.percentage);
  return ts && value != null ? { ts, value } : null;
}

// Breaths per minute over the night, whole and by stage.
function respiratorySleep(point) {
  const v = point.respiratoryRateSleepSummary;
  const date = civilToISO(v?.sampleTime?.civilTime);
  const rate = (stats) => num(stats?.breathsPerMinute);
  const full = rate(v?.fullSleepStats);
  if (!date || full == null) return null;
  return {
    date,
    respSleep: { full, deep: rate(v.deepSleepStats), light: rate(v.lightSleepStats), rem: rate(v.remSleepStats) },
  };
}

function hrvSample(point) {
  const v = point.heartRateVariability;
  const ts = v?.sampleTime?.physicalTime;
  const rmssd = num(v?.rootMeanSquareOfSuccessiveDifferencesMilliseconds);
  const sdnn = num(v?.standardDeviationMilliseconds);
  return ts && (rmssd != null || sdnn != null) ? { ts, rmssd, sdnn } : null;
}

const ZONES = { LIGHT: 'light', MODERATE: 'moderate', VIGOROUS: 'vigorous', PEAK: 'peak' };

// The day's heart rate zone limits. Unknown zones are ignored.
function hrZones(point) {
  const v = point.dailyHeartRateZones;
  const zones = {};
  for (const z of v?.heartRateZones || []) {
    const name = ZONES[z.heartRateZoneType];
    if (name) zones[name] = { min: num(z.minBeatsPerMinute), max: num(z.maxBeatsPerMinute) };
  }
  return v?.date && Object.keys(zones).length ? { date: isoDate(v.date), hrZones: zones } : null;
}

// Minutes in each zone, from a daily roll-up.
function zoneTimeDay(point) {
  const date = civilToISO(point.civilStartTime);
  const zoneMin = { light: null, moderate: null, vigorous: null, peak: null };
  let found = false;
  for (const z of point.timeInHeartRateZone?.timeInHeartRateZones || []) {
    const name = ZONES[z.heartRateZone];
    const seconds = num(z.duration?.replace(/s$/, ''));
    if (!name || seconds == null) continue;
    zoneMin[name] = Math.round(seconds / 60);
    found = true;
  }
  return date && found ? { date, zoneMin } : null;
}

function sleepSession(point) {
  const s = point.sleep;
  if (!s) return null;
  const stageTimeline = (s.stages || [])
    .map((stg) => ({ type: stg.type, start: stg.startTime || null, end: stg.endTime || null, minutes: durationMinutes(stg) || 0 }))
    .filter((stg) => stg.type && stg.minutes > 0)
    .sort((a, b) => ((a.start || '') < (b.start || '') ? -1 : 1));
  const stages = {};
  for (const stg of stageTimeline) stages[stg.type] = (stages[stg.type] || 0) + stg.minutes;
  const fromStages = (stages.DEEP || 0) + (stages.LIGHT || 0) + (stages.REM || 0) + (stages.ASLEEP || 0);
  return {
    start: s.interval?.startTime,
    end: s.interval?.endTime,
    durationMin: durationMinutes(s.interval),
    asleepMin: num(s.summary?.minutesAsleep) ?? fromStages,
    toSleepMin: num(s.summary?.minutesToFallAsleep),
    afterWakeMin: num(s.summary?.minutesAfterWakeUp),
    stages,
    stageTimeline,
    type: s.type,
    nap: s.metadata?.nap === true,
    main: s.metadata?.mainSleep === true,
    device: point.dataSource?.device?.displayName,
  };
}

function workout(point) {
  const e = point.exercise;
  const id = point.name || e?.interval?.startTime;
  if (!e || !id) return null;
  const summary = e.metricsSummary || {};
  const minutes = (duration) => (duration ? Math.round(parseFloat(duration) / 60) : null);
  const zones = summary.heartRateZoneDurations;
  return {
    id,
    type: e.exerciseType,
    displayName: e.displayName,
    start: e.interval?.startTime,
    durationMin: durationMinutes(e.interval),
    activeMin: minutes(e.activeDuration),
    calories: summary.caloriesKcal,
    distanceM: summary.distanceMillimeters != null ? Math.round(summary.distanceMillimeters / 1000) : null,
    avgHr: num(summary.averageHeartRateBeatsPerMinute),
    steps: num(summary.steps),
    azm: num(summary.activeZoneMinutes),
    zones: zones ? {
      light: minutes(zones.lightTime), moderate: minutes(zones.moderateTime),
      vigorous: minutes(zones.vigorousTime), peak: minutes(zones.peakTime),
    } : null,
    device: point.dataSource?.device?.displayName,
  };
}

function weight(point) {
  const ts = point.weight?.sampleTime?.physicalTime;
  const grams = num(point.weight?.weightGrams);
  return ts && grams ? { ts, weightKg: Math.round(grams / 10) / 100, heightCm: null } : null;
}

function height(point) {
  const ts = point.height?.sampleTime?.physicalTime;
  const mm = num(point.height?.heightMillimeters);
  return ts && mm ? { ts, weightKg: null, heightCm: Math.round(mm) / 10 } : null;
}

function skinTemperature(point) {
  const v = point.dailySleepTemperatureDerivations;
  if (!v?.date || v.nightlyTemperatureCelsius == null) return null;
  return { date: isoDate(v.date), skinTempC: v.nightlyTemperatureCelsius, skinTempBaselineC: v.baselineTemperatureCelsius ?? null };
}

// The device's own VO2 max. Zero is no measurement.
function deviceVo2(point) {
  const v = point.dailyVo2Max;
  const vo2Max = num(v?.vo2Max);
  return v?.date && vo2Max > 0 ? { date: isoDate(v.date), vo2MaxDevice: vo2Max } : null;
}

// The day's average body fat, from a daily roll-up.
function bodyFatDay(point) {
  const date = civilToISO(point.civilStartTime);
  const pct = num(point.bodyFat?.bodyFatPercentageAvg);
  return date && pct > 0 ? { date, bodyFatPct: Math.round(pct * 10) / 10 } : null;
}

// Shown exactly as the device reported it; the app does not interpret it.
function ecg(point) {
  const v = point.electrocardiogram;
  if (!v?.interval?.startTime) return null;
  return {
    id: point.name || v.interval.startTime,
    start: v.interval.startTime,
    avgHr: num(v.beatsPerMinuteAvg),
    result: v.resultClassification || null,
    samplingHz: v.samplingFrequencyHertz ?? null,
    scaling: v.millivoltsScalingFactor ?? null,
    waveform: v.waveformSamples || [],
  };
}

function irregularRhythm(point) {
  const v = point.irregularRhythmNotification;
  if (!v?.interval?.startTime) return null;
  return {
    id: point.name || v.interval.startTime,
    start: v.interval.startTime,
    end: v.interval.endTime || null,
    windows: (v.alertWindows || []).map((w) => ({ start: w.startTime, end: w.endTime, positive: !!w.positive })),
  };
}

// The tracker among the paired devices. Identifiers such as the MAC are dropped.
function tracker(devices) {
  const d = devices.find((x) => x.deviceType === 'TRACKER') || devices[0];
  if (!d) return null;
  return {
    name: d.deviceVersion || null,
    batteryLevel: d.batteryLevel ?? null,
    batteryStatus: d.batteryStatus || null,
    lastSyncTime: d.lastSyncTime || null,
  };
}

module.exports = {
  isoDate, civilToISO, num, durationMinutes, heartRateMinutes, stepMinutes, spo2Sample, respiratorySleep,
  hrvSample, hrZones, zoneTimeDay, sleepSession, workout, weight, height, skinTemperature, deviceVo2, bodyFatDay, ecg, irregularRhythm, tracker,
};
