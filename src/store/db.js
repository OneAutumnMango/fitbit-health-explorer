// db.js — local persistence (SQLite via node:sqlite) for daily metrics, scores,
// settings and sync state. Each row holds one JSON document.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_SETTINGS = {
  baselineWindowDays: 30,
  maxHeartRate: null, // null => derive from age (220 - age)
  sleepNeedBaseMinutes: 480,
  scoreWeights: {
    recovery: { hrv: 0.5, restingHr: 0.25, sleep: 0.15, respiratoryRate: 0.1 },
  },
  goals: { steps: 10000, activeZoneMinutes: 22, sleepMinutes: 480 },
};

const SYNC_KEY = '_sync';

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

  _transaction(fn) {
    this.db.exec('BEGIN');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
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

  // ---- sync bookkeeping ----
  getSyncState() {
    return { lastSyncedDate: null, lastSyncAt: null, ...this._get('settings', 'key', SYNC_KEY) };
  }
  setSyncState(patch) {
    this._put('settings', 'key', SYNC_KEY, { ...this.getSyncState(), ...patch });
    return this.getSyncState();
  }

  // ---- maintenance ----
  exportAll() {
    const byDate = (rows) => Object.fromEntries(rows.map((r) => [r.date, r]));
    return {
      version: 1,
      settings: this.getSettings(),
      dailyMetrics: byDate(this.getAllMetrics()),
      scores: byDate(this.getScoresRange()),
      sync: this.getSyncState(),
    };
  }
  reset() { this.db.exec('DELETE FROM daily; DELETE FROM scores; DELETE FROM settings;'); }
}

// Singleton convenience (most callers want one shared store).
let _instance = null;
function getStore(opts) {
  if (!_instance) _instance = new DataStore(opts).init();
  return _instance;
}

module.exports = { DataStore, getStore, DEFAULT_SETTINGS };
