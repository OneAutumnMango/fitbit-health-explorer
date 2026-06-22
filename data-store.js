// data-store.js — local persistence for metrics history, scores, journal,
// health records, and settings.
//
// Backed by a single JSON file written atomically. Pure JS (no native build),
// so it works identically in Electron's main process and in headless Node tests.
// The public API is storage-agnostic; a SQLite backend can replace the internals
// later without touching callers.
const fs = require('fs');
const path = require('path');

// Resolve a writable data directory. In Electron use userData; otherwise fall
// back to ./data next to the source (handy for headless tests).
function defaultDir() {
  try {
    const { app } = require('electron');
    if (app && app.getPath) return app.getPath('userData');
  } catch { /* not in electron */ }
  return path.join(__dirname, 'data');
}

const DEFAULT_SETTINGS = {
  baselineWindowDays: 30,
  maxHeartRate: null, // null => derive from age (220 - age)
  sleepNeedBaseMinutes: 480,
  scoreWeights: {
    recovery: { hrv: 0.5, restingHr: 0.25, sleep: 0.15, respiratoryRate: 0.1 },
  },
  goals: { steps: 10000, activeZoneMinutes: 22, sleepMinutes: 480 },
};

class DataStore {
  constructor(opts = {}) {
    this.dir = opts.dir || defaultDir();
    this.file = opts.file || path.join(this.dir, 'store.json');
    this.data = null;
  }

  // ---- lifecycle ----
  init() {
    if (this.data) return this;
    fs.mkdirSync(this.dir, { recursive: true });
    if (fs.existsSync(this.file)) {
      try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
      catch { this.data = null; }
    }
    if (!this.data) this.data = this._empty();
    // Ensure shape + settings defaults survive upgrades.
    this.data = Object.assign(this._empty(), this.data);
    this.data.settings = Object.assign({}, DEFAULT_SETTINGS, this.data.settings || {});
    this._persist();
    return this;
  }

  _empty() {
    return {
      version: 1,
      settings: { ...DEFAULT_SETTINGS },
      dailyMetrics: {}, // date -> metric object
      scores: {},       // date -> score object
      journal: [],      // entries
      healthRecords: [],
      sync: { lastSyncedDate: null, lastSyncAt: null },
    };
  }

  _persist() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  // ---- settings ----
  getSettings() { return { ...this.data.settings }; }
  getSetting(key, fallback) {
    return this.data.settings[key] !== undefined ? this.data.settings[key] : fallback;
  }
  setSetting(key, value) { this.data.settings[key] = value; this._persist(); }
  updateSettings(patch) {
    this.data.settings = Object.assign({}, this.data.settings, patch);
    this._persist();
    return this.getSettings();
  }

  // ---- daily metrics ----
  // Merge a partial metric object into a date's record (idempotent upsert).
  upsertDailyMetric(date, partial) {
    if (!date) throw new Error('upsertDailyMetric requires a date');
    const existing = this.data.dailyMetrics[date] || { date };
    this.data.dailyMetrics[date] = Object.assign(existing, partial, { date });
    this._persist();
    return this.data.dailyMetrics[date];
  }

  // Bulk upsert: { 'YYYY-MM-DD': {partial}, ... } — single write.
  upsertManyDailyMetrics(byDate) {
    for (const [date, partial] of Object.entries(byDate)) {
      const existing = this.data.dailyMetrics[date] || { date };
      this.data.dailyMetrics[date] = Object.assign(existing, partial, { date });
    }
    this._persist();
  }

  getDailyMetric(date) { return this.data.dailyMetrics[date] || null; }

  // Inclusive date range, sorted ascending by date.
  getMetricsRange(startDate, endDate) {
    return Object.values(this.data.dailyMetrics)
      .filter((m) => (!startDate || m.date >= startDate) && (!endDate || m.date <= endDate))
      .sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  getAllMetrics() { return this.getMetricsRange(); }

  // ---- scores ----
  saveScores(date, scores) {
    this.data.scores[date] = Object.assign({ date }, scores);
    this._persist();
    return this.data.scores[date];
  }
  getScores(date) { return this.data.scores[date] || null; }
  getScoresRange(startDate, endDate) {
    return Object.values(this.data.scores)
      .filter((s) => (!startDate || s.date >= startDate) && (!endDate || s.date <= endDate))
      .sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  // ---- journal ----
  addJournalEntry(entry) {
    const rec = Object.assign(
      { id: cryptoId(), createdAt: new Date().toISOString() },
      entry
    );
    this.data.journal.push(rec);
    this._persist();
    return rec;
  }
  getJournalEntries({ date, startDate, endDate, behaviorKey } = {}) {
    return this.data.journal
      .filter((e) => (!date || e.date === date))
      .filter((e) => (!startDate || e.date >= startDate))
      .filter((e) => (!endDate || e.date <= endDate))
      .filter((e) => (!behaviorKey || e.behaviorKey === behaviorKey))
      .sort((a, b) => (a.date < b.date ? 1 : -1));
  }
  deleteJournalEntry(id) {
    const before = this.data.journal.length;
    this.data.journal = this.data.journal.filter((e) => e.id !== id);
    this._persist();
    return this.data.journal.length < before;
  }

  // ---- health records ----
  addHealthRecord(rec) {
    const r = Object.assign({ id: cryptoId(), createdAt: new Date().toISOString() }, rec);
    this.data.healthRecords.push(r);
    this._persist();
    return r;
  }
  getHealthRecords() {
    return [...this.data.healthRecords].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }
  deleteHealthRecord(id) {
    const before = this.data.healthRecords.length;
    this.data.healthRecords = this.data.healthRecords.filter((r) => r.id !== id);
    this._persist();
    return this.data.healthRecords.length < before;
  }

  // ---- sync bookkeeping ----
  getSyncState() { return { ...this.data.sync }; }
  setSyncState(patch) {
    this.data.sync = Object.assign({}, this.data.sync, patch);
    this._persist();
    return this.getSyncState();
  }

  // ---- maintenance ----
  exportAll() { return JSON.parse(JSON.stringify(this.data)); }
  reset() { this.data = this._empty(); this._persist(); }
}

function cryptoId() {
  return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

// Singleton convenience (most callers want one shared store).
let _instance = null;
function getStore(opts) {
  if (!_instance) _instance = new DataStore(opts).init();
  return _instance;
}

module.exports = { DataStore, getStore, DEFAULT_SETTINGS };
