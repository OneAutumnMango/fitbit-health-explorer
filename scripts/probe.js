// probe.js — calls each Google Health endpoint phase 2 will need and saves the
// response shape, with personal values replaced, to <data dir>/probe/.
// Run: docker compose exec health node scripts/probe.js
const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../src/server/config');
const { createAuth } = require('../src/google/auth');
const { request } = require('../src/google/health-client');
const { addDays, todayISO } = require('../src/core/baselines');

const SAFE_STRING = /^(\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?|[A-Z]+(_[A-Z]+)*)$/;

// Same keys and array lengths; values carry no personal information.
function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]));
  }
  if (typeof value === 'string') return SAFE_STRING.test(value) ? value : 'x';
  if (typeof value === 'number') return 1;
  return value;
}

function redactMessage(message) {
  return String(message).replace(/[^\s()'"]+@[^\s()'"]+/g, 'x').replace(/\d{6,}/g, 'x');
}

const LISTS = [
  'heart-rate', 'steps', 'oxygen-saturation', 'daily-sleep-temperature-derivations', 'weight', 'height',
  'sleep', 'daily-heart-rate-variability', 'electrocardiogram', 'irregular-rhythm-notification',
  'respiratory-rate-sleep-summary', 'heart-rate-variability', 'daily-heart-rate-zones',
];
const ROLLUPS = ['distance', 'total-calories', 'sedentary-period', 'time-in-heart-rate-zone'];

function targets() {
  const civil = (iso) => {
    const [year, month, day] = iso.split('-').map(Number);
    return { date: { year, month, day } };
  };
  const today = todayISO();
  const range = { start: civil(addDays(today, -1)), end: civil(addDays(today, 1)) };
  const dataPoints = (type) => `/v4/users/me/dataTypes/${type}/dataPoints`;
  return [
    ...LISTS.map((t) => ({ name: t, method: 'GET', path: `${dataPoints(t)}?pageSize=3` })),
    ...ROLLUPS.map((t) => ({
      name: t, method: 'POST', path: `${dataPoints(t)}:dailyRollUp`, body: { range, windowSizeDays: 1 },
    })),
    ...['pairedDevices', 'settings'].map((n) => ({ name: n, method: 'GET', path: `/v4/users/me/${n}` })),
  ];
}

async function main() {
  const config = loadConfig();
  const auth = createAuth({
    dataDir: config.dataDir, redirectUri: config.redirectUri, googleClient: config.googleClient,
  });
  const token = await auth.getAccessToken();
  const outDir = path.join(config.dataDir, 'probe');
  fs.mkdirSync(outDir, { recursive: true });

  for (const { name, method, path: apiPath, body } of targets()) {
    let result;
    try {
      result = redact(await request(token, method, apiPath, body));
      console.log(`OK   ${name}`);
    } catch (e) {
      result = { error: { status: e.status ?? null, message: redactMessage(e.message) } };
      console.log(`FAIL ${name}: ${e.status ?? ''} ${result.error.message}`);
    }
    fs.writeFileSync(path.join(outDir, `${name}.json`), `${JSON.stringify(result, null, 2)}\n`);
  }
}

if (require.main === module) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { redact, redactMessage, targets };
