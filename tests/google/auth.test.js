const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { createAuth } = require('../../src/google/auth');
const { SCOPES } = require('../../src/google/health-client');

const REDIRECT = 'http://localhost:8080/oauth/callback';

function setup({ credentials = true, token, refresh, options } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-auth-'));
  if (credentials) {
    fs.writeFileSync(path.join(dataDir, 'credentials.json'), JSON.stringify({ web: { client_id: 'id', client_secret: 'secret' } }));
  }
  if (token !== undefined) {
    fs.writeFileSync(path.join(dataDir, 'token.json'), typeof token === 'string' ? token : JSON.stringify(token));
  }
  const calls = { authUrl: [], getToken: [] };
  class FakeClient {
    constructor(_id, _secret, redirectUri) { calls.redirectUri = redirectUri; }
    generateAuthUrl(opts) { calls.authUrl.push(opts); return 'https://accounts.example/consent'; }
    async getToken(code) {
      calls.getToken.push(code);
      return { tokens: { access_token: 'a1', refresh_token: 'r1', expiry_date: Date.now() + 3600000 } };
    }
    setCredentials() {}
    async refreshAccessToken() {
      if (refresh) return refresh();
      return { credentials: { access_token: 'a2', expiry_date: Date.now() + 3600000 } };
    }
  }
  const auth = createAuth({ dataDir, redirectUri: REDIRECT, OAuth2Client: FakeClient, ...options });
  const tokenFile = path.join(dataDir, 'token.json');
  const state = () => { auth.startUrl(); return calls.authUrl.at(-1).state; };
  const readToken = () => JSON.parse(fs.readFileSync(tokenFile));
  return { auth, calls, tokenFile, state, readToken };
}
const EXPIRED = { access_token: 'old', refresh_token: 'keep', expiry_date: 1 };

test('no credentials.json', () => {
  const { auth } = setup({ credentials: false });
  assert.deepEqual(auth.status(), { hasCredentials: false, connected: false, needsReconnect: false });
  assert.throws(() => auth.startUrl(), /credentials\.json/);
});
test('corrupt token.json is treated as not connected', () => {
  assert.equal(setup({ token: '{nope' }).auth.status().connected, false);
  assert.equal(setup({ token: 'null' }).auth.status().connected, false);
});
test('startUrl asks for offline access with a random state', () => {
  const { auth, calls } = setup();
  auth.startUrl(); auth.startUrl();
  const [a, b] = calls.authUrl;
  assert.match(a.state, /^[0-9a-f]{32,}$/);
  assert.notEqual(a.state, b.state);
  assert.equal(a.access_type, 'offline');
  assert.deepEqual(a.scope, SCOPES);
  assert.equal(calls.redirectUri, REDIRECT);
});
test('callback rejects missing, wrong, reused or stale state', async (t) => {
  const { auth, calls, state } = setup();
  const s = state();
  await assert.rejects(auth.handleCallback({ code: 'c' }), /state/);
  await assert.rejects(auth.handleCallback({ code: 'c', state: 'wrong' }), /state/);
  assert.equal(calls.getToken.length, 0);
  await auth.handleCallback({ code: 'c', state: s });
  await assert.rejects(auth.handleCallback({ code: 'c', state: s }), /state/);
  assert.equal(calls.getToken.length, 1);

  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const stale = state();
  t.mock.timers.tick(10 * 60 * 1000 + 1);
  await assert.rejects(auth.handleCallback({ code: 'c', state: stale }), /state/);
  assert.equal(calls.getToken.length, 1);
});
test('success writes a private token file', async () => {
  const { auth, state, tokenFile } = setup();
  await auth.handleCallback({ code: 'c', state: state() });
  assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
  assert.equal(auth.status().connected, true);
  assert.equal(await auth.getAccessToken(), 'a1');
});
test('completeFromUrl connects from a pasted address', async () => {
  const { auth, state } = setup();
  await assert.rejects(auth.completeFromUrl('not a url'), /address/);
  await assert.rejects(auth.completeFromUrl(REDIRECT), /code/);
  await auth.completeFromUrl(`${REDIRECT}?code=c&state=${state()}`);
  assert.equal(auth.status().connected, true);
});
test('refresh keeps the old refresh token', async () => {
  const { auth, readToken } = setup({ token: EXPIRED });
  assert.equal(await auth.getAccessToken(), 'a2');
  assert.equal(readToken().refresh_token, 'keep');
});
test('invalid_grant needs reconnect, a network error does not', async () => {
  const fail = (message) => () => { throw new Error(message); };
  const net = setup({ token: EXPIRED, refresh: fail('ECONNRESET') });
  await assert.rejects(net.auth.getAccessToken());
  assert.equal(net.auth.status().needsReconnect, false);
  const revoked = setup({ token: EXPIRED, refresh: fail('invalid_grant') });
  await assert.rejects(revoked.auth.getAccessToken());
  assert.equal(revoked.auth.status().needsReconnect, true);
  await revoked.auth.handleCallback({ code: 'c', state: revoked.state() });
  assert.equal(revoked.auth.status().needsReconnect, false);
});
test('disconnect removes the token, even during a refresh', async () => {
  let release;
  const { auth, tokenFile } = setup({ token: EXPIRED, refresh: () => new Promise((r) => { release = r; }) });
  const pending = auth.getAccessToken();
  auth.disconnect();
  release({ credentials: { access_token: 'a2' } });
  await assert.rejects(pending);
  assert.equal(fs.existsSync(tokenFile), false);
});
test('a client from the environment works without credentials.json and wins over it', () => {
  for (const credentials of [false, true]) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-auth-'));
    if (credentials) {
      fs.writeFileSync(path.join(dataDir, 'credentials.json'), JSON.stringify({ web: { client_id: 'file', client_secret: 'file' } }));
    }
    let used;
    class FakeClient {
      constructor(id, secret) { used = [id, secret]; }
      generateAuthUrl() { return 'u'; }
    }
    const auth = createAuth({ dataDir, redirectUri: REDIRECT, OAuth2Client: FakeClient,
      googleClient: { client_id: 'env', client_secret: 'envsecret' } });
    assert.equal(auth.status().hasCredentials, true);
    auth.startUrl();
    assert.deepEqual(used, ['env', 'envsecret']);
  }
});

test('a token call Google never answers is given up', async () => {
  const never = () => new Promise(() => {});
  const { auth } = setup({ token: EXPIRED, refresh: never, options: { timeoutMs: 20 } });
  const keepAlive = setTimeout(() => {}, 1000);
  await assert.rejects(auth.getAccessToken(), /Token refresh failed: Google did not answer/);
  clearTimeout(keepAlive);
});
