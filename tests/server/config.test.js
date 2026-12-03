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
