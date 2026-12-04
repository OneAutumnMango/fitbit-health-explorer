// config.js — environment parsing. An empty string counts as unset.
const path = require('path');

// The files the server serves: request path -> [file in public/, content type].
const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ...['renderer', 'api', 'info-content', 'charts', 'tooltip',
    ...['home', 'sleep', 'rhythm', 'recovery', 'training', 'activity', 'day', 'body', 'trends', 'info'].map((tab) => `tabs/${tab}`),
  ].map((name) => [`/${name}.js`, [`${name}.js`, 'text/javascript']]),
]);
const STATIC_PATHS = ['/index.html', ...STATIC_FILES.keys()];
// Names that always mean this machine. A page on another site that points its
// own name here (DNS rebinding) sends that name, which is refused.
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

// The host of a Host header or ALLOWED_HOSTS entry, without the port, or null.
function hostName(value) {
  if (!/^(\[[0-9a-f:.]+\]|[^\s:/\\@?#[\]]+)(:\d*)?$/i.test(value || '')) return null;
  try { return new URL(`http://${value}`).hostname; }
  catch { return null; }
}

function parseAllowedHosts(value) {
  return (value || '').split(',').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    // An IPv6 address may be written without brackets.
    const name = hostName(entry.split(':').length > 2 && !entry.startsWith('[') ? `[${entry}]` : entry);
    if (!name) throw new Error(`ALLOWED_HOSTS has an entry that is not a host name: ${entry}`);
    return name;
  });
}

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

function parseBackup(env) {
  const enabled = (env.BACKUP_ENABLED || 'true').toLowerCase();
  if (enabled !== 'true' && enabled !== 'false') throw new Error('BACKUP_ENABLED must be true or false');
  const time = env.BACKUP_TIME || '03:00';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error(`BACKUP_TIME must be a time as HH:MM: ${time}`);
  const count = (name, fallback, min) => {
    const text = env[name] || String(fallback);
    if (!/^\d+$/.test(text) || Number(text) < min) throw new Error(`${name} must be a whole number, ${min} or more: ${text}`);
    return Number(text);
  };
  return {
    enabled: enabled === 'true', time, keep: count('BACKUP_KEEP', 3, 1), keepWeekly: count('BACKUP_KEEP_WEEKLY', 4, 0),
    dir: env.BACKUP_DIR || null, // null => backups/ in the data folder
  };
}

function parseDemo(value) {
  const demo = (value || 'false').toLowerCase();
  if (demo !== 'true' && demo !== 'false') throw new Error('DEMO must be true or false');
  return demo === 'true';
}

// A message if backups go outside the data folder, which in a container is
// likely not a volume.
function backupDirWarning({ dataDir, backup: { dir } }) {
  if (!dir) return null;
  const within = path.relative(path.resolve(dataDir), path.resolve(dir));
  if (within !== '..' && !within.startsWith(`..${path.sep}`)) return null;
  return `BACKUP_DIR ${path.resolve(dir)} is outside the data folder: in a container it needs its own volume, `
    + 'or backups are lost when the container is replaced';
}

// A number from the environment, within [min, max].
function parseNumber(env, name, fallback, min, max) {
  const text = env[name] || String(fallback);
  const value = Number(text);
  if (!/^\d+(\.\d+)?$/.test(text) || value < min || value > max) {
    throw new Error(`${name} must be a number from ${min} to ${max}: ${text}`);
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
    demo: parseDemo(env.DEMO),
    port: Number(env.PORT || 8080),
    host: env.HOST || '127.0.0.1',
    dataDir: env.DATA_DIR || './data',
    redirectUri,
    googleClient: parseGoogleClient(env),
    callbackPath: parseRedirect(redirectUri).pathname,
    allowedHosts: new Set([...LOCAL_HOSTS, ...parseAllowedHosts(env.ALLOWED_HOSTS),
      ...(env.OAUTH_REDIRECT_URI ? [parseRedirect(redirectUri).hostname] : [])]),
    timeZone: parseTimeZone(env.TZ),
    backfillStart: parseDate(env.BACKFILL_START),
    backup: parseBackup(env),
    // At least 5 minutes, to stay well within Google's request limits.
    syncIntervalMs: parseNumber(env, 'SYNC_INTERVAL_MINUTES', 60, 5, 1440) * 60000,
    stepDelayMs: parseNumber(env, 'BACKFILL_STEP_DELAY_SECONDS', 1, 0, 3600) * 1000,
  };
}

module.exports = { loadConfig, backupDirWarning, hostName, STATIC_FILES };
