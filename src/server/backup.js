// backup.js — gzipped snapshots of health.db and which of them to keep. Only the
// database is copied: never token.json or credentials.json.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { Worker } = require('worker_threads');
const { backup, DatabaseSync } = require('node:sqlite');

const NAME = /^health-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z(?:_(\d{3}))?\.db\.gz$/;
const TEMP = /^\.snap-[A-Za-z0-9]{6}$/;
const STALE_MS = 3600000;
const FUTURE_SLACK_MS = 300000;
const PAGES_PER_STEP = 200;

const stampText = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');

// The time a backup name carries, or null if it is not a backup name.
function stampOf(name) {
  const m = NAME.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const time = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
  // Parsing rolls an impossible date over, so compare the round trip.
  return !Number.isNaN(time) && stampText(time) === `${y}${mo}${d}T${h}${mi}${s}Z` ? time : null;
}

// Backups in `dir`, oldest first by name (never by mtime).
function listBackups(dir) {
  let entries;
  try { entries = fs.readdirSync(dir); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return entries.sort().flatMap((file) => {
    const time = stampOf(file);
    if (time === null) return [];
    const stat = fs.lstatSync(path.join(dir, file), { throwIfNoEntry: false });
    return stat?.isFile() && stat.size ? [{ file, time, size: stat.size }] : [];
  });
}

// The Monday of a time's ISO week, as a number.
const isoWeek = (ms) => {
  const day = Math.floor(ms / 86400000);
  return day - ((day + 3) % 7); // day 0 was a Thursday
};

// The newest `keep`, plus the newest of each of the `weekly` earlier ISO weeks.
// The week of the newest backup never takes a weekly place. `items` oldest first.
function chooseKeep(items, keep, weekly) {
  const kept = new Set(items.slice(-keep));
  if (!weekly || !items.length) return kept;
  const seen = new Set([isoWeek(items.at(-1).time)]);
  let covered = 0;
  for (const item of [...items].reverse()) {
    if (kept.has(item) || seen.has(isoWeek(item.time))) continue;
    if (covered === weekly) break;
    seen.add(isoWeek(item.time));
    kept.add(item);
    covered++;
  }
  return kept;
}

// Checked off the main thread: it reads the whole database.
function verify(file) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { DatabaseSync } = require('node:sqlite');
      const { parentPort, workerData } = require('worker_threads');
      const db = new DatabaseSync(workerData, { readOnly: true });
      parentPort.postMessage(db.prepare('PRAGMA integrity_check(1)').get().integrity_check);
      db.close();`, { eval: true, workerData: file });
    let result;
    worker.on('message', (value) => { result = value; });
    worker.on('error', reject);
    worker.on('exit', () => (result === 'ok' ? resolve() : reject(new Error(`Integrity check failed: ${result}`))));
  });
}

async function sync(file) {
  const handle = await fs.promises.open(file, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

function removeStale(dir, now) {
  for (const name of fs.readdirSync(dir)) {
    if (!TEMP.test(name)) continue;
    const full = path.join(dir, name);
    const stat = fs.lstatSync(full, { throwIfNoEntry: false });
    if (stat?.isDirectory() && now - stat.mtimeMs > STALE_MS) fs.rmSync(full, { recursive: true, force: true });
  }
}

// Give the finished file its name, never replacing one. The counter goes above
// every one used for this second, so that name order is creation order.
function publish(temp, dir, now) {
  const stamp = stampText(now);
  const taken = fs.readdirSync(dir).map((name) => NAME.exec(name))
    .filter((m) => m && m[0].startsWith(`health-${stamp}`)).map((m) => Number(m[7] || 0));
  for (let n = taken.length ? Math.max(...taken) + 1 : 0; n < 1000; n++) {
    const file = `health-${stamp}${n ? `_${String(n).padStart(3, '0')}` : ''}.db.gz`;
    const full = path.join(dir, file);
    try {
      try { fs.linkSync(temp, full); }
      catch (e) {
        if (e.code === 'EEXIST') throw e;
        // No hard links here (some mounts): claim the name, then move onto it.
        fs.closeSync(fs.openSync(full, 'wx', 0o600));
        try { fs.renameSync(temp, full); }
        catch (error) { fs.rmSync(full, { force: true }); throw error; }
      }
      return file;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  throw new Error('Too many backups in one second');
}

function createBackups({ store, dir = path.join(store.dir, 'backups'), keep, keepWeekly, now = Date.now }) {
  let current = null; // the backup being made
  let lastError = null;

  async function snapshot() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    removeStale(dir, now());
    const stage = fs.mkdtempSync(path.join(dir, '.snap-'));
    let file;
    const time = now();
    try {
      const copy = path.join(stage, 'health.db');
      const packed = `${copy}.gz`;
      fs.closeSync(fs.openSync(copy, 'wx', 0o600));
      // From the store's own connection: its writes during the copy are carried
      // over, where another connection's would restart it or find it locked.
      await backup(store.db, copy, { rate: PAGES_PER_STEP });
      await verify(copy);
      await pipeline(fs.createReadStream(copy), zlib.createGzip(), fs.createWriteStream(packed, { flags: 'wx', mode: 0o600 }));
      await sync(packed);
      file = publish(packed, dir, time);
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
    await sync(dir);
    prune(file);
    return { file, size: fs.statSync(path.join(dir, file)).size };
  }

  // Future-dated files are neither counted nor deleted, and the one just made is
  // never deleted, even if the clock is behind.
  function prune(made) {
    const items = listBackups(dir).filter((b) => b.file === made || b.time <= now() + FUTURE_SLACK_MS);
    const kept = chooseKeep(items, keep, keepWeekly);
    for (const old of items) {
      if (kept.has(old) || old.file === made) continue;
      try { fs.rmSync(path.join(dir, old.file), { force: true }); }
      catch (e) { console.error(`[backup] could not delete ${old.file}: ${e.message}`); }
    }
  }

  const report = (e) => {
    lastError = e.message;
    console.error(`[backup] failed: ${e.message}`);
  };

  return {
    dir,
    hasData: () => store.hasData(),
    list: () => listBackups(dir),
    // Newest not dated in the future; if all are, the newest of them.
    newest() {
      const all = listBackups(dir);
      return all.filter((b) => b.time <= now() + FUTURE_SLACK_MS).at(-1) || all.at(-1) || null;
    },
    // Joins the backup in progress if there is one.
    create() {
      if (current) return current;
      if (!store.hasData()) return Promise.reject(new Error('There is no data to back up yet'));
      current = snapshot().then(
        (made) => { lastError = null; return made; },
        (e) => { report(e); throw e; },
      ).finally(() => { current = null; });
      return current;
    },
    report,
    error: () => lastError,
  };
}

module.exports = { createBackups, listBackups, chooseKeep, stampOf, FUTURE_SLACK_MS };
