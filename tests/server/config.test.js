const { test } = require('node:test');
const assert = require('node:assert');
const { loadConfig } = require('../../src/server/config');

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
