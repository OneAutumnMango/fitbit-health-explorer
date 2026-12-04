// The README's restore commands, run as written (without Docker).
const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DataStore } = require('../../src/store/db');
const { createBackups } = require('../../src/server/backup');

test('the restore steps in the README bring the backup back', async (t) => {
  const readme = fs.readFileSync(path.join(__dirname, '../../README.md'), 'utf8');
  const script = /### Restore\n[\s\S]*?```bash\n([\s\S]*?)```/.exec(readme)[1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-restore-'));
  const data = path.join(root, 'data');
  const store = new DataStore({ dir: data }).init();
  store.upsertDailyMetric('2026-06-22', { hrv: 50 });
  const { file } = await createBackups({ store, keep: 3, keepWeekly: 0 }).create();
  store.upsertDailyMetric('2026-06-23', { hrv: 60 });
  // A writer that died part way leaves its journal; it must not meet the restored file.
  store.db.exec('PRAGMA cache_size=1; BEGIN');
  for (let i = 0; i < 2000; i++) store.upsertDailyMetric(`d${i}`, { filler: 'x'.repeat(500) });
  assert.ok(fs.existsSync(path.join(data, 'health.db-journal')));
  const journal = fs.readFileSync(path.join(data, 'health.db-journal'));
  store.db.exec('ROLLBACK');
  store.close();
  for (const name of ['health.db-journal', 'health.db-wal', 'health.db-shm']) fs.writeFileSync(path.join(data, name), journal);

  assert.match(script, /^docker compose stop health$/m);
  assert.match(script, /^sudo chown -R 1000:1000 data$/m);
  assert.match(script, /^docker compose up -d health$/m);
  assert.doesNotMatch(script, /compose start/);
  // The file steps run in the container, as its user, with data/ at /data.
  const [, inside] = /^docker compose run --rm --no-deps -T health sh -ec '\n([\s\S]*?)^'$/m.exec(script);
  assert.match(inside, /^ *cd \/data$/m);
  execFileSync('sh', ['-ec', inside.replace('cd /data', 'cd data').replace(/health-YYYYMMDDTHHMMSSZ\.db\.gz/g, file)], { cwd: root });

  for (const name of ['health.db-journal', 'health.db-wal', 'health.db-shm']) {
    assert.equal(fs.existsSync(path.join(data, name)), false, name);
  }
  assert.equal(fs.statSync(path.join(data, 'health.db')).mode & 0o777, 0o600);
  const restored = new DataStore({ dir: data }).init();
  t.after(() => restored.close());
  assert.deepEqual(restored.getAllMetrics().map((m) => m.date), ['2026-06-22']);
  assert.equal(restored.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});
