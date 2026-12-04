const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { DatabaseSync } = require('node:sqlite');
const { DataStore } = require('../../src/store/db');
const { createBackups, listBackups, chooseKeep, stampOf } = require('../../src/server/backup');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-bak-'));
function setup(t, options = {}) {
  const store = new DataStore({ dir: tmp() }).init();
  t.after(() => store.close());
  const clock = { now: Date.parse('2026-06-24T03:00:00Z') };
  const dir = path.join(store.dir, 'backups');
  const backups = createBackups({ store, keep: 3, keepWeekly: 4, now: () => clock.now, ...options });
  return { store, backups, clock, dir };
}
const names = (dir) => listBackups(dir).map((b) => b.file);
// The database inside a backup, opened.
function open(file) {
  const out = path.join(tmp(), 'health.db');
  fs.writeFileSync(out, zlib.gunzipSync(fs.readFileSync(file)));
  return new DatabaseSync(out, { readOnly: true });
}
const touch = (dir, name, text = 'x') => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};

test('a backup is a gzipped, sound copy of the database only, readable by the owner only', async (t) => {
  const { store, backups, dir } = setup(t);
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  fs.writeFileSync(path.join(store.dir, 'token.json'), '{"refresh_token":"SECRET-TOKEN"}');
  fs.writeFileSync(path.join(store.dir, 'credentials.json'), '{"client_secret":"SECRET-CLIENT"}');
  const made = await backups.create();
  assert.equal(made.file, 'health-20260624T030000Z.db.gz');
  assert.deepEqual(fs.readdirSync(dir), [made.file]); // no temp files left
  const full = path.join(dir, made.file);
  assert.equal(made.size, fs.statSync(full).size);
  assert.equal(fs.statSync(full).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.doesNotMatch(zlib.gunzipSync(fs.readFileSync(full)).toString('latin1'), /SECRET/);
  const db = open(full);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily').get().n, 1);
  db.close();
});
test('writes continue during a backup, which stays consistent', async (t) => {
  const { store, backups, dir } = setup(t);
  const minute = (i) => new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString().slice(0, 16);
  const rows = (from, n) => Array.from({ length: n }, (_, i) => ({ minute: minute(from + i), avg: 60, min: 55, max: 70, n: 9 }));
  store.upsertHrMinutes(rows(0, 60000));
  let done = false;
  let written = 60000;
  const running = backups.create().finally(() => { done = true; });
  while (!done) {
    store.upsertHrMinutes(rows(written, 100));
    written += 100;
    await new Promise((r) => setTimeout(r, 1));
  }
  const db = open(path.join(dir, (await running).file));
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM intraday_hr').get();
  assert.ok(n >= 60000 && n % 100 === 0, `whole transactions only: ${n}`);
  db.close();
});
test('never overwrites: a second backup in the same second gets a counter', async (t) => {
  const { store, backups, dir } = setup(t, { keep: 5 });
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  touch(dir, 'health-20260624T030000Z_004.db.gz', 'old');
  assert.equal((await backups.create()).file, 'health-20260624T030000Z_005.db.gz');
  assert.equal(fs.readFileSync(path.join(dir, 'health-20260624T030000Z_004.db.gz'), 'utf8'), 'old');
});
test('two requests at once make one backup', async (t) => {
  const { store, backups, dir } = setup(t);
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  const [a, b] = await Promise.all([backups.create(), backups.create()]);
  assert.equal(a.file, b.file);
  assert.equal(names(dir).length, 1);
});
test('no data, no backup', async (t) => {
  const { store, backups, dir } = setup(t);
  assert.equal(backups.hasData(), false);
  store.updateSettings({ sex: 'female' });
  await assert.rejects(backups.create(), /no data/i);
  assert.equal(fs.existsSync(dir), false);
  store.upsertBody([{ ts: '2026-06-01T00:00:00Z', weightKg: 60 }]);
  assert.equal(backups.hasData(), true);
});
test('a failure is kept until a backup succeeds and leaves nothing behind', async (t) => {
  const blocker = path.join(tmp(), 'file');
  fs.writeFileSync(blocker, '');
  const store = new DataStore({ dir: tmp() }).init();
  t.after(() => store.close());
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  const backups = createBackups({ store, dir: path.join(blocker, 'sub'), keep: 3, keepWeekly: 0 });
  t.mock.method(console, 'error', () => {});
  await assert.rejects(backups.create());
  assert.match(backups.error(), /ENOTDIR/);
  fs.rmSync(blocker);
  await backups.create();
  assert.equal(backups.error(), null);
});
test('lists only non-empty regular files with the exact name, oldest first', () => {
  const dir = tmp();
  for (const name of ['health-20260102T000000Z.db.gz', 'health-20260101T000000Z_001.db.gz', 'health-20260101T000000Z.db.gz',
    'health-20261301T000000Z.db.gz', 'health-20260101T000000Z.db', 'health-20260101T000000Z.db.gz.bak', 'xhealth-20260101T000000Z.db.gz']) touch(dir, name);
  touch(dir, 'health-20260103T000000Z.db.gz', '');
  fs.mkdirSync(path.join(dir, 'health-20260104T000000Z.db.gz'));
  fs.symlinkSync(path.join(dir, 'health-20260102T000000Z.db.gz'), path.join(dir, 'health-20260105T000000Z.db.gz'));
  assert.deepEqual(names(dir), ['health-20260101T000000Z.db.gz', 'health-20260101T000000Z_001.db.gz', 'health-20260102T000000Z.db.gz']);
  assert.deepEqual(listBackups(path.join(dir, 'missing')), []);
});
test('keeps the newest N and the newest of each earlier ISO week', () => {
  const items = ['0504', '0505', '0511', '0517', '0518', '0525', '0601', '0602', '0603', '0604']
    .map((d) => ({ file: d, time: stampOf(`health-2026${d}T030000Z.db.gz`) }));
  const kept = (keep, weekly) => [...chooseKeep(items, keep, weekly)].map((b) => b.file).sort();
  assert.deepEqual(kept(3, 0), ['0602', '0603', '0604']);
  // 0601 shares the newest week; 0525, 0518, 0517 (week of the 11th) and 0505.
  assert.deepEqual(kept(3, 4), ['0505', '0517', '0518', '0525', '0602', '0603', '0604']);
  assert.deepEqual(kept(3, 2), ['0518', '0525', '0602', '0603', '0604']);
});
test('retention deletes only its own files and leaves future-dated ones', async (t) => {
  const { store, backups, dir } = setup(t, { keep: 1, keepWeekly: 0 });
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  const keepers = ['health-20270101T000000Z.db.gz', 'notes.txt', 'health-20260101.db.gz'];
  for (const name of [...keepers, 'health-20260601T000000Z.db.gz']) touch(dir, name);
  const made = await backups.create();
  assert.deepEqual(fs.readdirSync(dir).sort(), [...keepers, made.file].sort());
  // The newest that is not future-dated.
  assert.equal(backups.newest().file, made.file);
});
test('the backup just made survives even if the clock is behind the others', async (t) => {
  const { store, backups, dir } = setup(t, { keep: 1, keepWeekly: 0 });
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  touch(dir, 'health-20260624T030400Z.db.gz'); // 4 minutes ahead: within the slack
  const made = await backups.create();
  assert.ok(names(dir).includes(made.file));
});
test('removes its own old temp folders and nothing else', async (t) => {
  const { store, backups, dir } = setup(t);
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  const old = new Date(Date.parse('2026-06-24T00:00:00Z'));
  for (const name of ['.snap-abc123', '.snap-new456', '.other']) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, 'health.db'), 'x');
  }
  for (const name of ['.snap-abc123', '.other']) fs.utimesSync(path.join(dir, name), old, old);
  const now = new Date(Date.parse('2026-06-24T03:00:00Z'));
  fs.utimesSync(path.join(dir, '.snap-new456'), now, now);
  await backups.create();
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith('.')).sort(), ['.other', '.snap-new456']);
});
