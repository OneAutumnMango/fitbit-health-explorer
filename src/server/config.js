// config.js — environment parsing. An empty string counts as unset.
const STATIC_PATHS = ['/', '/index.html', '/styles.css', '/renderer.js', '/api.js', '/info-content.js'];

function parseRedirect(value) {
  let url;
  try { url = new URL(value); } catch { url = null; }
  const ok = url && (url.protocol === 'http:' || url.protocol === 'https:')
    && !url.pathname.startsWith('/api/') && !STATIC_PATHS.includes(url.pathname);
  if (!ok) {
    throw new Error('OAUTH_REDIRECT_URI must be an http(s) URL with its own path, '
      + 'such as /oauth/callback (not /, /api/... or a page file)');
  }
  return url;
}

function parseTimeZone(value) {
  if (!value) return null;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); }
  catch { throw new Error(`TZ is not a known time zone: ${value}`); }
  return value;
}

function parseDate(value) {
  if (!value) return null;
  const time = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  // Parsing rolls 2025-02-29 over into March, so compare the round trip.
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw new Error(`BACKFILL_START must be a date as YYYY-MM-DD: ${value}`);
  }
  return value;
}

// The OAuth client, if both variables are set; otherwise credentials.json is used.
function parseGoogleClient(env) {
  const client_id = env.GOOGLE_CLIENT_ID?.trim();
  const client_secret = env.GOOGLE_CLIENT_SECRET?.trim();
  return client_id && client_secret ? { client_id, client_secret } : null;
}

function loadConfig(env = process.env) {
  const redirectUri = env.OAUTH_REDIRECT_URI || 'http://localhost:8080/oauth/callback';
  return {
    port: Number(env.PORT || 8080),
    host: env.HOST || '127.0.0.1',
    dataDir: env.DATA_DIR || './data',
    redirectUri,
    googleClient: parseGoogleClient(env),
    callbackPath: parseRedirect(redirectUri).pathname,
    timeZone: parseTimeZone(env.TZ),
    backfillStart: parseDate(env.BACKFILL_START),
  };
}

module.exports = { loadConfig };
