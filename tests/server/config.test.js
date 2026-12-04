const { test } = require('node:test');
const assert = require('node:assert');
const { loadConfig, backupDirWarning } = require('../../src/server/config');

test('defaults', () => {
  const c = loadConfig({});
  assert.equal(c.port, 8080); assert.equal(c.host, '127.0.0.1'); assert.equal(c.timeZone, null);
  assert.equal(c.redirectUri, 'http://localhost:8080/oauth/callback');
  assert.equal(c.callbackPath, '/oauth/callback');
});
test('empty strings count as unset', () => {
  const c = loadConfig({ PORT: '', TZ: '', OAUTH_REDIRECT_URI: '' });
  assert.equal(c.port, 8080); assert.equal(c.timeZone, null);
  assert.equal(c.callbackPath, '/oauth/callback');
});
test('custom redirect', () => assert.equal(loadConfig({ OAUTH_REDIRECT_URI: 'https://example.com/callback' }).callbackPath, '/callback'));
test('rejects bad redirect', () => {
  for (const v of ['nope', 'ftp://x/cb', 'https://x.com/api/cb', 'https://x.com/', 'https://x.com/api.js'])
    assert.throws(() => loadConfig({ OAUTH_REDIRECT_URI: v }), /OAUTH_REDIRECT_URI/);
});
test('rejects bad time zone', () => assert.throws(() => loadConfig({ TZ: 'Mars/Base' }), /TZ/));
test('Google client from the environment needs both values', () => {
  assert.equal(loadConfig({}).googleClient, null);
  assert.equal(loadConfig({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: '' }).googleClient, null);
  assert.deepEqual(loadConfig({ GOOGLE_CLIENT_ID: ' id ', GOOGLE_CLIENT_SECRET: 'secret' }).googleClient,
    { client_id: 'id', client_secret: 'secret' });
});
test('BACKFILL_START is an optional calendar date', () => {
  assert.equal(loadConfig({}).backfillStart, null);
  assert.equal(loadConfig({ BACKFILL_START: '' }).backfillStart, null);
  assert.equal(loadConfig({ BACKFILL_START: '2024-02-29' }).backfillStart, '2024-02-29');
  for (const v of ['2024', '2025-02-29', '2024-13-01', '01/02/2024', '2024-01-01T00:00:00Z']) {
    assert.throws(() => loadConfig({ BACKFILL_START: v }), /BACKFILL_START/, v);
  }
});

test('the redirect path cannot be any served file', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '../../public');
  const files = fs.readdirSync(root, { recursive: true }).filter((f) => /\.(js|css|html)$/.test(f));
  assert.ok(files.includes('charts.js') && files.some((f) => f.startsWith('tabs')));
  for (const file of files) {
    assert.throws(() => loadConfig({ OAUTH_REDIRECT_URI: `https://x.com/${file.replaceAll('\\', '/')}` }),
      /OAUTH_REDIRECT_URI/, file);
  }
});
test('a missing Host is no host; a bad ALLOWED_HOSTS entry is rejected', () => {
  const { hostName } = require('../../src/server/config');
  assert.equal(hostName(undefined), null);
  assert.equal(hostName(''), null);
  assert.throws(() => loadConfig({ ALLOWED_HOSTS: 'http://nas.local' }), /ALLOWED_HOSTS/);
});
test('backup settings have defaults', () => {
  assert.deepEqual(loadConfig({ BACKUP_ENABLED: '', BACKUP_TIME: '', BACKUP_DIR: '' }).backup,
    { enabled: true, time: '03:00', keep: 3, keepWeekly: 4, dir: null });
  assert.deepEqual(loadConfig({ BACKUP_ENABLED: 'False', BACKUP_TIME: '23:59', BACKUP_KEEP: '7', BACKUP_KEEP_WEEKLY: '0', BACKUP_DIR: '/b' }).backup,
    { enabled: false, time: '23:59', keep: 7, keepWeekly: 0, dir: '/b' });
});
test('invalid backup settings fail startup', () => {
  for (const [name, values] of Object.entries({
    BACKUP_ENABLED: ['yes', '0'], BACKUP_TIME: ['3:00', '24:00', '03:60', '0300'],
    BACKUP_KEEP: ['0', '-1', '1.5', 'x'], BACKUP_KEEP_WEEKLY: ['-1', '1.5', 'x'],
  })) {
    for (const value of values) assert.throws(() => loadConfig({ [name]: value }), new RegExp(name), `${name}=${value}`);
  }
});
test('a backup folder outside the data folder is pointed out', () => {
  const warn = (env) => backupDirWarning(loadConfig(env));
  for (const env of [{}, { BACKUP_DIR: './data/b' }, { DATA_DIR: '/data', BACKUP_DIR: '/data/..b' }]) assert.equal(warn(env), null);
  for (const env of [{ DATA_DIR: '/data', BACKUP_DIR: '/backups' }, { DATA_DIR: '/data', BACKUP_DIR: '/data/../x' }]) {
    assert.match(warn(env), /outside the data folder/);
  }
});

test('sync interval and backfill pause are configurable within limits', () => {
  assert.equal(loadConfig({}).syncIntervalMs, 3600000);
  assert.equal(loadConfig({}).stepDelayMs, 1000);
  assert.equal(loadConfig({ SYNC_INTERVAL_MINUTES: '15', BACKFILL_STEP_DELAY_SECONDS: '0' }).syncIntervalMs, 900000);
  assert.equal(loadConfig({ BACKFILL_STEP_DELAY_SECONDS: '2.5' }).stepDelayMs, 2500);
  for (const bad of ['1', '2000', 'hourly', '-5']) {
    assert.throws(() => loadConfig({ SYNC_INTERVAL_MINUTES: bad }), /SYNC_INTERVAL_MINUTES/);
  }
  assert.throws(() => loadConfig({ BACKFILL_STEP_DELAY_SECONDS: 'x' }), /BACKFILL_STEP_DELAY_SECONDS/);
});
test('DEMO is off unless true', () => {
  assert.equal(loadConfig({}).demo, false);
  assert.equal(loadConfig({ DEMO: '' }).demo, false);
  assert.equal(loadConfig({ DEMO: 'false' }).demo, false);
  assert.equal(loadConfig({ DEMO: 'true' }).demo, true);
  assert.throws(() => loadConfig({ DEMO: 'yes' }), /DEMO must be true or false/);
});
