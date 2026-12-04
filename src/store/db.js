// db.js — local persistence (SQLite via node:sqlite) for daily metrics, scores,
// settings, sync state, intraday samples and event records. Documents are stored
// as JSON; samples and body measurements as columns.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { localDate } = require('../core/dates');

const DEFAULT_SETTINGS = {
  baselineWindowDays: 30,
  // User settings (GET/PUT /api/settings); null means not answered.
  sex: null,
  waistCm: null,
  paFrequency: null,
  paDuration: null,
  paIntensity: null,
  maxHeartRate: null, // null => derive from age
  sleepNeedBaseMinutes: 480,
  workDays: [1, 2, 3, 4, 5], // 0 Sunday … 6 Saturday
  scoreWeights: {
    recovery: { hrv: 0.5, restingHr: 0.25, sleep: 0.15, respiratoryRate: 0.1 },
  },
  goals: { steps: 10000, activeZoneMinutes: 22, sleepMinutes: 480 },
};

const SYNC_KEY = '_sync';

const TABLES = [
  'daily', 'scores', 'settings', 'intraday_hr', 'intraday_steps', 'intraday_spo2',
  'intraday_hrv', 'sleep_sessions', 'workouts', 'body', 'ecg', 'irn',
];
const SAMPLES = {
  hr: { table: 'intraday_hr', key: 'minute', unitMs: 60000 },
  steps: { table: 'intraday_steps', key: 'minute', unitMs: 60000 },
  spo2: { table: 'intraday_spo2', key: 'ts', unitMs: 1000 },
  hrvSample: { table: 'intraday_hrv', key: 'ts', unitMs: 1000 },
};

// A range bound rounded up to the stored precision, without the 'Z', so that
// plain string comparison against stored instants is half-open and uses the key.
function bound(instant, unitMs) {
  const rounded = new Date(Math.ceil(Date.parse(instant) / unitMs) * unitMs);
  return rounded.toISOString().slice(0, unitMs === 60000 ? 16 : 19);
}

class DataStore {
  constructor(opts = {}) {
    this.dir = opts.dir || process.env.DATA_DIR || './data';
    this.db = null;
  }

  // ---- lifecycle ----
  init() {
    if (this.db) return this;
    fs.mkdirSync(this.dir, { recursive: true });
    this.db = new DatabaseSync(path.join(this.dir, 'health.db'));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS daily (date TEXT PRIMARY KEY, json TEXT);
      CREATE TABLE IF NOT EXISTS scores (date TEXT PRIMARY KEY, json TEXT);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, json TEXT);
      CREATE TABLE IF NOT EXISTS intraday_hr (minute TEXT PRIMARY KEY, avg REAL, min REAL, max REAL, n INTEGER);
      CREATE TABLE IF NOT EXISTS intraday_steps (minute TEXT PRIMARY KEY, steps INTEGER);
      CREATE TABLE IF NOT EXISTS intraday_spo2 (ts TEXT PRIMARY KEY, value REAL);
      CREATE TABLE IF NOT EXISTS intraday_hrv (ts TEXT PRIMARY KEY, rmssd REAL, sdnn REAL);
      CREATE TABLE IF NOT EXISTS sleep_sessions (start TEXT PRIMARY KEY, "end" TEXT, date TEXT, is_main INTEGER, json TEXT);
      CREATE TABLE IF NOT EXISTS workouts (id TEXT PRIMARY KEY, start TEXT, json TEXT);
      CREATE TABLE IF NOT EXISTS body (ts TEXT PRIMARY KEY, weight_kg REAL, height_cm REAL);
      CREATE TABLE IF NOT EXISTS ecg (id TEXT PRIMARY KEY, start TEXT, json TEXT);
      CREATE TABLE IF NOT EXISTS irn (id TEXT PRIMARY KEY, start TEXT, json TEXT);
    `);
    return this;
  }

  close() {
    if (this.db) this.db.close();
    this.db = null;
  }

  _get(table, keyColumn, key) {
    const row = this.db.prepare(`SELECT json FROM ${table} WHERE ${keyColumn} = ?`).get(key);
    return row ? JSON.parse(row.json) : null;
  }

  _put(table, keyColumn, key, value) {
    this.db.prepare(
      `INSERT INTO ${table} (${keyColumn}, json) VALUES (?, ?)
       ON CONFLICT(${keyColumn}) DO UPDATE SET json = excluded.json`
    ).run(key, JSON.stringify(value));
  }

  _range(table, start, end) {
    return this.db.prepare(
      `SELECT json FROM ${table} WHERE date >= ? AND date <= ? ORDER BY date`
    ).all(start || '', end || '9999-99-99').map((row) => JSON.parse(row.json));
  }

  // A transaction inside another one is part of it.
  _transaction(fn) {
    if (this.inTransaction) return fn();
    this.db.exec('BEGIN');
    this.inTransaction = true;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    } finally {
      this.inTransaction = false;
    }
  }

  // ---- settings ----
  getSettings() {
    const settings = { ...DEFAULT_SETTINGS };
    for (const row of this.db.prepare('SELECT key, json FROM settings WHERE key != ?').all(SYNC_KEY)) {
      settings[row.key] = JSON.parse(row.json);
    }
    return settings;
  }
  getSetting(key, fallback) {
    const value = this.getSettings()[key];
    return value !== undefined ? value : fallback;
  }
  setSetting(key, value) {
    if (value === undefined) this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    else this._put('settings', 'key', key, value);
  }
  updateSettings(patch) {
    this._transaction(() => {
      for (const [key, value] of Object.entries(patch)) this.setSetting(key, value);
    });
    return this.getSettings();
  }

  // ---- daily metrics ----
  // Merge a partial metric object into a date's record (idempotent upsert).
  upsertDailyMetric(date, partial) {
    if (!date) throw new Error('upsertDailyMetric requires a date');
    const record = Object.assign(this.getDailyMetric(date) || { date }, partial, { date });
    this._put('daily', 'date', date, record);
    return record;
  }

  // Bulk upsert: { 'YYYY-MM-DD': {partial}, ... } — all or nothing.
  upsertManyDailyMetrics(byDate) {
    this._transaction(() => {
      for (const [date, partial] of Object.entries(byDate)) this.upsertDailyMetric(date, partial);
    });
  }

  getDailyMetric(date) { return this._get('daily', 'date', date); }

  // Inclusive date range, sorted ascending by date.
  getMetricsRange(startDate, endDate) { return this._range('daily', startDate, endDate); }

  getAllMetrics() { return this.getMetricsRange(); }

  // ---- scores ----
  saveScores(date, scores) {
    const record = Object.assign({ date }, scores);
    this._put('scores', 'date', date, record);
    return record;
  }
  getScores(date) { return this._get('scores', 'date', date); }
  getScoresRange(startDate, endDate) { return this._range('scores', startDate, endDate); }

  // Run one prepared statement for every row, all or nothing.
  _insertAll(sql, rows, values) {
    const statement = this.db.prepare(sql);
    this._transaction(() => {
      for (const row of rows) statement.run(...values(row));
    });
  }

  _samples(kind, columns, from, to) {
    const { table, key, unitMs } = SAMPLES[kind];
    return this.db.prepare(
      `SELECT ${columns} FROM ${table} WHERE ${key} >= ? AND ${key} < ? ORDER BY ${key}`
    ).all(bound(from, unitMs), bound(to, unitMs)).map((row) => ({ ...row }));
  }

  // ---- intraday samples ----
  upsertHrMinutes(rows) {
    this._insertAll(
      `INSERT INTO intraday_hr (minute, avg, min, max, n) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(minute) DO UPDATE SET avg = excluded.avg, min = excluded.min, max = excluded.max, n = excluded.n`,
      rows, (r) => [r.minute, r.avg, r.min, r.max, r.n]);
  }
  upsertStepMinutes(rows) {
    this._insertAll(
      `INSERT INTO intraday_steps (minute, steps) VALUES (?, ?)
       ON CONFLICT(minute) DO UPDATE SET steps = excluded.steps`,
      rows, (r) => [r.minute, r.steps]);
  }
  upsertSpo2(rows) {
    this._insertAll(
      `INSERT INTO intraday_spo2 (ts, value) VALUES (?, ?)
       ON CONFLICT(ts) DO UPDATE SET value = excluded.value`,
      rows, (r) => [r.ts, r.value]);
  }

  upsertHrvSamples(rows) {
    this._insertAll(
      `INSERT INTO intraday_hrv (ts, rmssd, sdnn) VALUES (?, ?, ?)
       ON CONFLICT(ts) DO UPDATE SET rmssd = excluded.rmssd, sdnn = excluded.sdnn`,
      rows, (r) => [r.ts, r.rmssd ?? null, r.sdnn ?? null]);
  }

  // Instants [from, to), sorted ascending.
  getHrMinutes(from, to) { return this._samples('hr', 'minute, avg, min, max, n', from, to); }
  getStepMinutes(from, to) { return this._samples('steps', 'minute, steps', from, to); }
  getSpo2(from, to) { return this._samples('spo2', 'ts, value', from, to); }
  getHrvSamples(from, to) { return this._samples('hrvSample', 'ts, rmssd, sdnn', from, to); }

  // Timestamp of the latest stored sample of a kind in SAMPLES, or null.
  newestSample(kind) {
    const { table, key } = SAMPLES[kind];
    return this.db.prepare(`SELECT MAX(${key}) AS newest FROM ${table}`).get().newest;
  }

  // First and last heart-rate minute, or null if there are none.
  hrSpan() {
    const { first, last } = this.db.prepare(
      // One subquery each: SQLite reads the whole table for both in one.
      'SELECT (SELECT MIN(minute) FROM intraday_hr) AS first, (SELECT MAX(minute) FROM intraday_hr) AS last').get();
    return first ? { first, last } : null;
  }

  // Oldest sample timestamp, or null.
  oldestSample(kind) {
    const { table, key } = SAMPLES[kind];
    return this.db.prepare(`SELECT MIN(${key}) AS oldest FROM ${table}`).get().oldest;
  }

  // Up to `limit` samples of instants [from, to) that come after the timestamp
  // `after`, ascending. For reading a long history in pieces.
  getSamplePage(kind, { from, to, after = '', limit }) {
    const { table, key, unitMs } = SAMPLES[kind];
    // One lower bound only: with two, SQLite may scan from the first on every page.
    return this.db.prepare(
      `SELECT * FROM ${table} WHERE ${key} ${after ? '>' : '>='} ? AND ${key} < ? ORDER BY ${key} LIMIT ?`
    ).all(after || bound(from, unitMs), bound(to, unitMs), limit).map((row) => ({ ...row }));
  }

  // First and last date of 'daily', 'scores' or 'sleep_sessions' (nulls if empty).
  dateSpan(table) {
    if (!['daily', 'scores', 'sleep_sessions'].includes(table)) throw new Error(`No dates in ${table}`);
    return { ...this.db.prepare(`SELECT MIN(date) AS first, MAX(date) AS last FROM ${table}`).get() };
  }

  // ---- sleep sessions ----
  // A session belongs to the local date on which it ended. It replaces stored
  // sessions that overlap it, because Google may revise a session's start.
  // Sessions of the same call never replace each other. Returns the dates that a
  // replaced session left or moved to, when a revision changed its date.
  upsertSleepSessions(sessions, timeZone) {
    const complete = sessions.filter((s) => s.start && s.end);
    const remove = this.db.prepare(
      'DELETE FROM sleep_sessions WHERE julianday(start) < julianday(?) AND julianday("end") > julianday(?)');
    const replaced = this.db.prepare(
      'SELECT date FROM sleep_sessions WHERE julianday(start) < julianday(?) AND julianday("end") > julianday(?)');
    const moved = new Set();
    const insert = this.db.prepare(
      `INSERT INTO sleep_sessions (start, "end", date, is_main, json) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(start) DO UPDATE SET "end" = excluded."end", date = excluded.date,
         is_main = excluded.is_main, json = excluded.json`);
    this._transaction(() => {
      for (const s of complete) {
        const date = localDate(s.end, timeZone || 'UTC');
        for (const old of replaced.all(s.end, s.start)) {
          if (old.date !== date) moved.add(old.date).add(date);
        }
        remove.run(s.end, s.start);
      }
      for (const s of complete) {
        insert.run(s.start, s.end, localDate(s.end, timeZone || 'UTC'), s.nap ? 0 : 1, JSON.stringify(s));
      }
    });
    return [...moved];
  }
  // File every session under its end date in `timeZone`. Returns the dates that
  // lost or gained one.
  redateSleepSessions(timeZone) {
    const update = this.db.prepare('UPDATE sleep_sessions SET date = ? WHERE start = ?');
    const changed = new Set();
    this._transaction(() => {
      for (const row of this.db.prepare('SELECT start, "end", date FROM sleep_sessions').all()) {
        const date = localDate(row.end, timeZone);
        if (date === row.date) continue;
        update.run(date, row.start);
        changed.add(row.date).add(date);
      }
    });
    return [...changed];
  }
  // Inclusive date range, oldest first.
  getSleepSessions(fromDate, toDate) {
    return this.db.prepare(
      'SELECT date, json FROM sleep_sessions WHERE date >= ? AND date <= ? ORDER BY date, start'
    ).all(fromDate || '', toDate || '9999-99-99').map((row) => ({ ...JSON.parse(row.json), date: row.date }));
  }

  // ---- workouts, ECG, irregular rhythm ----
  _upsertEvents(table, rows) {
    this._insertAll(
      `INSERT INTO ${table} (id, start, json) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET start = excluded.start, json = excluded.json`,
      rows, (r) => [r.id, r.start ?? null, JSON.stringify(r)]);
  }
  // The condition for events that started before the instant `before`, if given.
  // Compared as times, since stored starts differ in precision.
  _before(before) {
    return before ? ['WHERE julianday(start) < julianday(?)', [before]] : ['', []];
  }
  // Newest first; a limit of -1 means all.
  _events(table, limit = -1, offset = 0, before = undefined) {
    const [where, values] = this._before(before);
    return this.db.prepare(`SELECT json FROM ${table} ${where} ORDER BY start DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...values, limit, offset).map((row) => JSON.parse(row.json));
  }
  upsertWorkouts(rows) { this._upsertEvents('workouts', rows); }
  getWorkouts({ limit = 50, offset = 0, before } = {}) { return this._events('workouts', limit, offset, before); }
  countWorkouts(before) {
    const [where, values] = this._before(before);
    return this.db.prepare(`SELECT COUNT(*) AS n FROM workouts ${where}`).get(...values).n;
  }
  upsertEcg(rows) { this._upsertEvents('ecg', rows); }
  getEcg() { return this._events('ecg'); }
  getEcgById(id) { return this._get('ecg', 'id', id); }
  // Newest first, with the number of waveform samples in place of the waveform,
  // which SQLite drops before it reaches JavaScript.
  getEcgSummaries() {
    return this.db.prepare(
      `SELECT json_remove(json, '$.waveform') AS json, json_array_length(json, '$.waveform') AS samples
       FROM ecg ORDER BY start DESC, id DESC`
    ).all().map((row) => ({ ...JSON.parse(row.json), samples: row.samples || 0 }));
  }
  upsertIrn(rows) { this._upsertEvents('irn', rows); }
  getIrn() { return this._events('irn'); }

  // ---- body measurements ----
  // Weight and height may arrive separately: null never overwrites a value.
  upsertBody(rows) {
    this._insertAll(
      `INSERT INTO body (ts, weight_kg, height_cm) VALUES (?, ?, ?)
       ON CONFLICT(ts) DO UPDATE SET weight_kg = COALESCE(excluded.weight_kg, weight_kg),
         height_cm = COALESCE(excluded.height_cm, height_cm)`,
      rows, (r) => [r.ts, r.weightKg ?? null, r.heightCm ?? null]);
  }
  // Oldest first, optionally from an instant onwards.
  getBody(fromInstant) {
    return this.db.prepare(
      'SELECT ts, weight_kg AS weightKg, height_cm AS heightCm FROM body WHERE ts >= ? ORDER BY ts'
    ).all(fromInstant ? bound(fromInstant, 1000) : '').map((row) => ({ ...row }));
  }

  // ---- sync bookkeeping ----
  getSyncState() {
    return { lastSyncedDate: null, lastSyncAt: null, ...this._get('settings', 'key', SYNC_KEY) };
  }
  setSyncState(patch) {
    this._put('settings', 'key', SYNC_KEY, { ...this.getSyncState(), ...patch });
    return this.getSyncState();
  }

  // ---- maintenance ----
  // Whether any health data is stored; settings and sync state do not count.
  hasData() {
    return TABLES.filter((table) => table !== 'settings' && table !== 'scores')
      .some((table) => this.db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get());
  }

  exportAll() {
    const byDate = (rows) => Object.fromEntries(rows.map((r) => [r.date, r]));
    return {
      version: 1,
      settings: this.getSettings(),
      dailyMetrics: byDate(this.getAllMetrics()),
      scores: byDate(this.getScoresRange()),
      sync: this.getSyncState(),
      intradayHr: this.getHrMinutes('0000-01-01T00:00:00Z', '9999-12-31T00:00:00Z'),
      intradaySteps: this.getStepMinutes('0000-01-01T00:00:00Z', '9999-12-31T00:00:00Z'),
      intradaySpo2: this.getSpo2('0000-01-01T00:00:00Z', '9999-12-31T00:00:00Z'),
      intradayHrv: this.getHrvSamples('0000-01-01T00:00:00Z', '9999-12-31T00:00:00Z'),
      sleepSessions: this.getSleepSessions(),
      workouts: this._events('workouts'),
      body: this.getBody(),
      ecg: this.getEcg(),
      irn: this.getIrn(),
    };
  }
  reset() { this.db.exec(TABLES.map((table) => `DELETE FROM ${table};`).join(' ')); }
}

// Singleton convenience (most callers want one shared store).
let _instance = null;
function getStore(opts) {
  if (!_instance) _instance = new DataStore(opts).init();
  return _instance;
}

module.exports = { DataStore, getStore, DEFAULT_SETTINGS, TABLES };
