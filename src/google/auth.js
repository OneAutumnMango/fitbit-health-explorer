// auth.js — Google OAuth for the web server: consent URL, callback, token file
// and refresh. Codes and tokens are never logged.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const google = require('google-auth-library');
const { SCOPES } = require('./health-client');

const STATE_TTL_MS = 10 * 60 * 1000;
const TOKEN_TIMEOUT_MS = 30000;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
}

function createAuth({ dataDir, redirectUri, googleClient = null, OAuth2Client = google.OAuth2Client,
  timeoutMs = TOKEN_TIMEOUT_MS,
}) {
  const credentialsFile = path.join(dataDir, 'credentials.json');
  const tokenFile = path.join(dataDir, 'token.json');
  let pending = null; // the one outstanding { state, createdAt }
  let needsReconnect = false;

  function credentials() {
    if (googleClient) return googleClient;
    const file = readJson(credentialsFile);
    const c = file?.installed || file?.web;
    return c?.client_id && c?.client_secret ? c : null;
  }

  function loadToken() {
    const token = readJson(tokenFile);
    return token?.refresh_token || token?.access_token ? token : null;
  }

  function saveToken(token) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${tokenFile}.tmp`;
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, JSON.stringify(token, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, tokenFile);
  }

  function client() {
    const c = credentials();
    if (!c) throw new Error('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or add credentials.json to the data folder');
    const oauth = new OAuth2Client(c.client_id, c.client_secret, redirectUri);
    // Ends the request itself; withDeadline below also covers its retries.
    if (oauth.transporter) oauth.transporter.defaults = { timeout: timeoutMs };
    return oauth;
  }

  // A token call that never answers would block every later sync.
  function withDeadline(call) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Google did not answer in time')), timeoutMs);
    });
    return Promise.race([call, late]).finally(() => clearTimeout(timer));
  }

  function startUrl() {
    const oauth = client();
    const state = crypto.randomBytes(32).toString('hex');
    pending = { state, createdAt: Date.now() };
    return oauth.generateAuthUrl({
      access_type: 'offline',
      scope: SCOPES,
      prompt: 'select_account consent',
      redirect_uri: redirectUri,
      state,
    });
  }

  async function handleCallback({ code, state }) {
    if (!pending || state !== pending.state || Date.now() - pending.createdAt > STATE_TTL_MS) {
      throw new Error('Sign-in state is missing or expired. Start Connect again.');
    }
    if (!code) throw new Error('No authorization code was returned');
    pending = null;
    const { tokens } = await withDeadline(client().getToken(code));
    saveToken(tokens);
    needsReconnect = false;
  }

  async function completeFromUrl(pasted) {
    let url;
    try { url = new URL(String(pasted).trim()); }
    catch { throw new Error('Paste the full address from the browser address bar'); }
    const code = url.searchParams.get('code');
    if (!code) throw new Error('That address has no sign-in code');
    await handleCallback({ code, state: url.searchParams.get('state') });
  }

  async function getAccessToken() {
    const token = loadToken();
    if (!token) throw new Error('Not connected to Google');
    if (token.access_token && token.expiry_date > Date.now() + 60000) return token.access_token;

    const oauth = client();
    oauth.setCredentials(token);
    let refreshed;
    try {
      ({ credentials: refreshed } = await withDeadline(oauth.refreshAccessToken()));
    } catch (e) {
      if (e.response?.data?.error === 'invalid_grant' || /invalid_grant/.test(e.message)) needsReconnect = true;
      throw new Error(`Token refresh failed: ${e.message}`);
    }
    // Disconnected or reconnected while refreshing: do not overwrite that.
    if (loadToken()?.refresh_token !== token.refresh_token) throw new Error('Connection changed during refresh');
    saveToken({ ...token, ...refreshed, refresh_token: refreshed.refresh_token || token.refresh_token });
    needsReconnect = false;
    return refreshed.access_token;
  }

  function disconnect() {
    fs.rmSync(tokenFile, { force: true });
    pending = null;
    needsReconnect = false;
  }

  return {
    status: () => ({ hasCredentials: !!credentials(), connected: !!loadToken(), needsReconnect }),
    startUrl, handleCallback, completeFromUrl, getAccessToken, disconnect,
  };
}

module.exports = { createAuth };
