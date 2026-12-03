// config.js — environment parsing. An empty string counts as unset.
const STATIC_PATHS = ['/', '/index.html', '/styles.css', '/renderer.js', '/api.js'];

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

function loadConfig(env = process.env) {
  const redirectUri = env.OAUTH_REDIRECT_URI || 'http://localhost:8080/oauth/callback';
  return {
    port: Number(env.PORT || 8080),
    host: env.HOST || '127.0.0.1',
    dataDir: env.DATA_DIR || './data',
    redirectUri,
    callbackPath: parseRedirect(redirectUri).pathname,
    timeZone: parseTimeZone(env.TZ),
  };
}

module.exports = { loadConfig };
