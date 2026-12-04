// demo.js — what the server runs on in demo mode: a store of made-up data in a
// new temporary folder, and stand-ins that never read credentials or call Google.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DataStore } = require('../store/db');
const { seedDemo } = require('./seed');

const DEMO_MESSAGE = 'Not available in demo mode';

const refuse = () => { throw new Error(DEMO_MESSAGE); };
const auth = {
  status: () => ({ hasCredentials: true, connected: true, needsReconnect: false }),
  startUrl: refuse,
  handleCallback: refuse,
  completeFromUrl: refuse,
  getAccessToken: refuse,
  disconnect: refuse,
};
const scheduler = {
  runNow: () => Promise.resolve(),
  start() {},
  stop() {},
  status: () => ({ running: false, lastError: null, lastFailed: [], backfilling: false, backfillError: null }),
};

// `close` removes the temporary folder.
function demoServices({ now = new Date(), timeZone = 'UTC' } = {}) {
  const store = new DataStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'fitbit-demo-')) });
  const close = () => {
    store.close();
    fs.rmSync(store.dir, { recursive: true, force: true });
  };
  try {
    store.init();
    seedDemo(store, { now, timeZone });
  } catch (e) {
    close();
    throw e;
  }
  return { store, auth, scheduler, close };
}

module.exports = { demoServices, DEMO_MESSAGE };
