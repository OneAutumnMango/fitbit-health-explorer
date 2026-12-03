# Server Foundation (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-optimized:subagent-driven-development (recommended) or superpowers-optimized:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the current dashboard as a Dockerised web app with SQLite storage and hourly sync, replacing Electron.
**Architecture:** One Node process: `server.js` (node:http) serves `public/` and a JSON API, `scheduler.js` runs `sync.js`, `db.js` stores to SQLite, `auth.js` handles Google OAuth. Page loads read only the database.
**Tech Stack:** Node 24, `node:sqlite`, `node:http`, `node:test`, google-auth-library, Docker Compose, plain browser JS.
**Spec:** `docs/specs/2026-12-03-server-dashboard-features-design.md` (phase 1 only)
**Assumptions:**
- Assumes the Google endpoints the app uses today still work; will NOT work if they changed.
- Assumes Docker is available for tests (host Node is 18, which lacks `node:sqlite`).
- Assumes one user and one process per data directory; will NOT work with two containers on one volume.

## Global Constraints

- Node 22.13 or newer; Docker image `node:24-slim`.
- Only runtime dependency: `google-auth-library`. No web framework, no chart library.
- No login or authentication of the dashboard.
- Compose publishes `127.0.0.1:8080:8080`; volume `/data` holds `health.db`, `token.json`, `credentials.json`.
- `OAUTH_REDIRECT_URI` default `http://localhost:8080/oauth/callback`; start fails if it is not a valid http(s) URL or its path starts with `/api/`.
- State-changing routes require `Content-Type: application/json`; no CORS headers; tokens and credentials are never returned or logged.
- Scores stay unchanged in this phase.
- Test command (called `$T` below):
  `docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/app -w /app node:24-slim npm test`

## Review Focus

1. One metric fails during a sync: the others are saved and the window is fetched again next run (Task 5).
2. Days with no tracker data: they must not trigger a 90-day refetch every hour (Task 5).
3. UTC container, user east or west of UTC: sleep and "today" land on the local date (Tasks 3, 4).
4. Refresh token revoked: reconnect banner, stored data still shown, no crash loop (Tasks 6, 7, 8).
5. Fresh install with no `credentials.json` or corrupt `token.json`: server starts and says what to do (Tasks 6, 7).

## File Structure

Tasks 1–6 created files at the root; Task 6A moves them. Tasks 7–9 use the paths below.

| Path | Responsibility |
|---|---|
| `src/store/db.js` | SQLite store |
| `src/core/{scoring,baselines,insights,dates}.js` | Scores, baselines, view payloads, dates |
| `src/google/{auth,health-client}.js` | OAuth and API calls |
| `src/sync/sync.js` | Sync window, fetch, persist, rescore |
| `src/server/{server,scheduler,config}.js` | HTTP, scheduling, environment |
| `public/{index.html,styles.css,renderer.js,api.js}` | Browser UI |
| `scripts/probe.js` | Record response shapes for phase 2 |
| `Dockerfile`, `compose.yml`, `.dockerignore` | Deployment |
| deleted | `main.js`, `preload.js`, `data-store.js` |

---|---|
| `db.js` (new, replaces `data-store.js`) | SQLite store |
| `config.js` (new) | Environment parsing |
| `dates.js` (new) | Time-zone date helpers |
| `auth.js` (new) | OAuth and token file |
| `health-client.js` | API calls and response shaping only |
| `sync.js` | Sync window, fetch, persist, rescore |
| `insights.js` | Read-only view payloads |
| `scheduler.js` (new) | Hourly and manual runs, single-run lock |
| `server.js` (new) | HTTP, API, static files |
| `public/{index.html,styles.css,renderer.js,api.js}` | Browser UI |
| `scripts/probe.js` (new) | Record response shapes for phase 2 |
| `Dockerfile`, `compose.yml`, `.dockerignore` | Deployment |
| deleted | `main.js`, `preload.js`, `data-store.js` |

---

### Task 1: SQLite store

**Files:**
- Create: `db.js`
- Delete: `data-store.js`
- Modify: `package.json` (add `"engines": {"node": ">=22.13"}`), `insights.js`, `sync.js` (imports), `tests/{baselines,scoring,insights}.test.js` (import `../db`)
- Test: `tests/db.test.js` (rename of `tests/data-store.test.js`)

**Interfaces:**
- Consumes: nothing
- Produces: `new DataStore({dir}).init()`, `getStore({dir}?)`, `DEFAULT_SETTINGS`, `close()`, and the existing methods with unchanged signatures: `getSettings, getSetting(key, fallback), setSetting, updateSettings, upsertDailyMetric, upsertManyDailyMetrics, getDailyMetric, getMetricsRange(start?, end?), getAllMetrics, saveScores, getScores, getScoresRange(start?, end?), getSyncState, setSyncState, exportAll, reset`

**Security flag:** `none`

- [x] **Step 1: Install dependencies and record the baseline** before changing code.
  Run: `docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/app -w /app node:24-slim sh -c "npm install --ignore-scripts && npm test"`
  Expected: all existing tests pass. If any fail, stop and report.
- [x] **Step 2: Write failing tests.** Move `tests/data-store.test.js` to `tests/db.test.js`, import `../db`, delete the `journal CRUD` test (journal is not carried over, per spec), and add:

```js
test('data lives in health.db', () => {
  const s = freshStore(); s.upsertDailyMetric('2026-06-22', { hrv: 50 });
  assert.ok(fs.existsSync(path.join(s.dir, 'health.db')));
});
test('bulk upsert is atomic', () => {
  const s = freshStore();
  assert.throws(() => s.upsertManyDailyMetrics({ '2026-06-20': { steps: 1 }, '2026-06-21': { steps: 1n } }));
  assert.equal(s.getDailyMetric('2026-06-20'), null);
});
test('same date twice does not duplicate', () => {
  const s = freshStore();
  s.upsertDailyMetric('2026-06-22', { steps: 1 }); s.upsertDailyMetric('2026-06-22', { steps: 2 });
  assert.deepEqual(s.getAllMetrics().map((m) => m.steps), [2]);
});
```

- [x] **Step 3:** Run `$T`. Expected: FAIL, `Cannot find module '../db'`.
- [x] **Step 4: Implement `db.js`** with `DatabaseSync` from `node:sqlite`. Tables: `daily(date TEXT PRIMARY KEY, json TEXT)`, `scores(date TEXT PRIMARY KEY, json TEXT)`, `settings(key TEXT PRIMARY KEY, json TEXT)`; sync state is stored under settings key `_sync` and excluded from `getSettings()`. Defaults come from `DEFAULT_SETTINGS`. Default dir: `process.env.DATA_DIR || ./data`. Bulk upsert runs in one transaction.
- [x] **Step 5:** Run `$T`. Expected: PASS.
- [x] **Step 6: Commit** `git add -A db.js data-store.js insights.js sync.js tests package.json package-lock.json && git commit -m "feat: replace JSON store with SQLite"`

### Task 2: Config

**Files:** Create `config.js`; Test `tests/config.test.js`

**Interfaces:**
- Consumes: nothing
- Produces: `loadConfig(env = process.env) -> {port:number, host:string, dataDir:string, redirectUri:string, callbackPath:string, timeZone:string|null}`

**Security flag:** `security`

**Does NOT cover:** whether the redirect URL is registered with Google or reachable.

- [x] **Step 1: Failing tests**

```js
test('defaults', () => {
  const c = loadConfig({});
  assert.equal(c.port, 8080); assert.equal(c.host, '127.0.0.1'); assert.equal(c.timeZone, null);
  assert.equal(c.redirectUri, 'http://localhost:8080/oauth/callback');
  assert.equal(c.callbackPath, '/oauth/callback');
});
test('custom redirect', () => assert.equal(loadConfig({ OAUTH_REDIRECT_URI: 'https://example.com/callback' }).callbackPath, '/callback'));
test('rejects bad redirect', () => {
  for (const v of ['nope', 'ftp://x/cb', 'https://x.com/api/cb', 'https://x.com/', 'https://x.com/api.js'])
    assert.throws(() => loadConfig({ OAUTH_REDIRECT_URI: v }), /OAUTH_REDIRECT_URI/);
});
test('rejects bad time zone', () => assert.throws(() => loadConfig({ TZ: 'Mars/Base' }), /TZ/));
```

A path of `/` or one equal to a static file would shadow the UI, so both are rejected.

- [x] **Step 2:** Run `$T`. Expected: FAIL, module not found.
- [x] **Step 3: Implement** reading `PORT`, `HOST`, `DATA_DIR` (default `./data`), `OAUTH_REDIRECT_URI`, `TZ`. An empty string counts as unset. Reserved static paths: `/index.html`, `/styles.css`, `/renderer.js`, `/api.js`.
- [x] **Step 4:** Run `$T`. Expected: PASS.
- [x] **Step 5: Commit** `git add config.js tests/config.test.js && git commit -m "feat: environment config"`

### Task 3: Time-zone dates

**Files:** Create `dates.js`; Modify `baselines.js`, `sync.js`; Test `tests/dates.test.js`, `tests/sync.test.js`

**Interfaces:**
- Consumes: nothing
- Produces: `localDate(instant: string|Date, timeZone='UTC') -> 'YYYY-MM-DD'`; `todayISO(timeZone='UTC')` in `baselines.js`; `buildRecords(dash, {timeZone='UTC'}={})`

**Security flag:** `none`

- [x] **Step 1: Failing tests**

```js
test('localDate crosses midnight both ways', () => {
  assert.equal(localDate('2026-06-21T23:30:00Z', 'Pacific/Auckland'), '2026-06-22');
  assert.equal(localDate('2026-06-22T03:00:00Z', 'America/New_York'), '2026-06-21');
});
test('localDate across DST change', () =>
  assert.equal(localDate('2026-03-29T23:30:00Z', 'Europe/London'), '2026-03-30'));
// tests/sync.test.js
test('sleep lands on the local wake date', () => {
  const r = buildRecords({ sleep: { sessions: [{ start: '2026-06-21T12:00:00Z', end: '2026-06-21T19:00:00Z', durationMin: 420, asleepMin: 400, stages: {} }] } }, { timeZone: 'Pacific/Auckland' });
  assert.ok(r['2026-06-22']);
});
test('longest session wins when a nap shares the date', () => {
  const s = (start, end, d) => ({ start, end, durationMin: d, asleepMin: d, stages: {} });
  const r = buildRecords({ sleep: { sessions: [s('2026-06-22T14:00:00Z', '2026-06-22T14:30:00Z', 30), s('2026-06-21T23:00:00Z', '2026-06-22T06:00:00Z', 420)] } });
  assert.equal(r['2026-06-22'].sleepDurationMin, 420);
});
```

- [x] **Step 2:** Run `$T`. Expected: the new tests FAIL.
- [x] **Step 3: Implement** `localDate` with `Intl.DateTimeFormat('en-CA', {timeZone, year:'numeric', month:'2-digit', day:'2-digit'})`. In `buildRecords`, replace `s.end.slice(0, 10)` and keep the longest session per date regardless of input order.
- [x] **Step 4:** Run `$T`. Expected: PASS.
- [x] **Step 5: Commit** `git add dates.js baselines.js sync.js tests && git commit -m "fix: group days by user time zone"`

### Task 4: API client without Electron

**Files:** Modify `health-client.js`; Test `tests/health-client.test.js`

**Interfaces:**
- Consumes: `localDate(instant, timeZone)`
- Produces: `getDashboard({days, accessToken, timeZone='UTC', now=new Date(), request?}) -> dashboard` (same shape as today); `getTimeZone({accessToken, request?}) -> string|null`; `request(accessToken, method, apiPath, body)` rejecting with `Error` that has `.status`; exported `SCOPES`

**Security flag:** `security`

**Does NOT cover:** pagination and retry (phase 2).

- [x] **Step 1: Failing tests** using a fake `request` that records calls and returns `{}`:

```js
test('roll-up range covers local today', async () => {
  const calls = [];
  await getDashboard({ days: 3, accessToken: 't', timeZone: 'Pacific/Auckland', now: new Date('2026-06-21T23:30:00Z'),
    request: async (_t, m, p, b) => { calls.push({ m, p, b }); return {}; } });
  const steps = calls.find((c) => c.p.includes('/steps/'));
  assert.deepEqual(steps.b.range.start.date, { year: 2026, month: 6, day: 20 });
  assert.deepEqual(steps.b.range.end.date, { year: 2026, month: 6, day: 23 });
});
test('sleep page leaves room for naps', async () => { /* same fake, days: 3 */ 
  assert.match(calls.find((c) => c.p.includes('/sleep/')).p, /pageSize=10/); });
test('new scopes requested', () =>
  ['settings', 'ecg', 'irn'].forEach((n) => assert.ok(SCOPES.includes(`https://www.googleapis.com/auth/googlehealth.${n}.readonly`))));
test('one failing metric does not fail the dashboard', async () => { /* fake throws for '/steps/' */
  assert.ok(d.activity.steps.error); assert.ok(!d.recovery.hrv.error); });
```

The second and fourth tests use the same `getDashboard` call shape as the first. The range end is the day after local today, treating the end as exclusive; Task 9 confirms this against the real account.

- [x] **Step 2:** Run `$T`. Expected: FAIL.
- [x] **Step 3: Implement.** Delete all OAuth, token and `electron` code (it moves to Task 6). Range = `days` calendar dates ending local today. Sleep `pageSize` = `Math.max(days * 3, 10)`. `getTimeZone` reads `timeZone` from `GET /v4/users/me/settings`, returning `null` if absent or on error.
- [x] **Step 4:** Run `$T`. Expected: PASS.
- [x] **Step 5: Commit** `git add health-client.js tests/health-client.test.js && git commit -m "refactor: API client takes token and time zone"`

### Task 5: Sync, read model and scheduler

**Files:** Modify `sync.js`, `insights.js`; Create `scheduler.js`; Test `tests/sync.test.js`, `tests/insights.test.js`, `tests/scheduler.test.js`

**Interfaces:**
- Consumes: `getDashboard(...)`, `getTimeZone(...)`, `DataStore`, `todayISO(timeZone)`, `buildRecords(dash, {timeZone})`
- Produces:
  - `computeSyncWindow(store, {today, historyDays=90, overlapDays=3}) -> {fetchStart, today, days}`
  - `runSync({store, accessToken, health, timeZone=null}) -> {datesWritten, failed: string[]}`
  - `getCachedInsights(store, {days=30})`, `getTrends(store, {days=30})`
  - `createScheduler({run, intervalMs=3600000}) -> {start(), stop(), runNow(): Promise, status(): {running, lastError, lastFailed}}`

**Security flag:** `none`

**Does NOT cover:** intraday data, backfill past 90 days, rate-limit backoff (phase 2).

- [x] **Step 1: Failing tests.** Replace the four `computeSyncWindow` tests and remove `refreshAndGetInsights`/`trimDashboard` usage:

```js
// never synced -> 90 days
assert.equal(computeSyncWindow(s, { today: '2026-06-22' }).days, 90);
// synced today, with no stored rows at all (tracker not worn) -> 3 days
s.setSyncState({ lastSyncedDate: '2026-06-22' });
assert.equal(computeSyncWindow(s, { today: '2026-06-22' }).fetchStart, '2026-06-20');
// offline since 06-10 -> from 06-10
s.setSyncState({ lastSyncedDate: '2026-06-10' });
assert.equal(computeSyncWindow(s, { today: '2026-06-22' }).days, 13);
```

`runSync` with a fake `health`: (a) a dashboard with `activity.steps = {error:'x'}` saves HRV, returns `failed: ['steps']`, leaves `lastSyncedDate` unchanged, and sets `lastSyncAt`; (b) all good sets `lastSyncedDate` to today; (c) every metric errored throws and writes nothing; (d) with `timeZone: null` it stores the result of `getTimeZone` in setting `timeZone`, with a non-null value it uses that and does not call it.

Scheduler: two `runNow()` calls while one is pending invoke `run` once and resolve together; a rejecting `run` sets `status().lastError`, and the next `runNow()` runs again; `start()` runs immediately and again after `intervalMs` (use `mock.timers`).

- [x] **Step 2:** Run `$T`. Expected: FAIL.
- [x] **Step 3: Implement.** Window start = earlier of `today-2` and `lastSyncedDate`, never before `today-89`. Effective zone = `timeZone || fetched || stored 'timeZone' || 'UTC'`. `runSync` also saves `profile`, `lastExercise` (only when not errored), `device`, then `scoring.recomputeAll(store)`. `insights.js` loses all network code. The scheduler never lets a rejection escape the timer.
- [x] **Step 4:** Run `$T`. Expected: PASS.
- [x] **Step 5: Commit** `git add sync.js insights.js scheduler.js tests && git commit -m "feat: scheduled incremental sync"`

### Task 6: Google connection

**Files:** Create `auth.js`; Test `tests/auth.test.js`

**Interfaces:**
- Consumes: `SCOPES`, `config.redirectUri`
- Produces: `createAuth({dataDir, redirectUri, OAuth2Client?}) ->` `{ status(): {hasCredentials, connected, needsReconnect}, startUrl(): string, handleCallback({code, state}): Promise<void>, completeFromUrl(pasted: string): Promise<void>, getAccessToken(): Promise<string>, disconnect(): void }`

**Security flag:** `security`

**Does NOT cover:** multiple accounts; reconnecting a different account keeps the earlier account's data.

- [x] **Step 1: Failing tests** with a temp dir and fake `OAuth2Client`:
  - no `credentials.json`: `status()` is `{hasCredentials:false, connected:false, needsReconnect:false}`, `startUrl()` throws `/credentials\.json/`
  - corrupt `token.json`: `connected:false`, no throw
  - `startUrl()` passes a random `state` of at least 32 hex chars, `access_type:'offline'`, `scope: SCOPES`, and `redirectUri`
  - `handleCallback` rejects missing, wrong, reused, or older-than-10-minutes `state`, and does not call `getToken`
  - success writes `token.json` with mode `0o600`
  - `completeFromUrl('http://localhost:8080/oauth/callback?code=c&state=<s>')` connects; a string without `code` rejects
  - a refresh response lacking `refresh_token` keeps the old one
  - refresh failing with `invalid_grant` sets `needsReconnect:true`; a network error does not
  - `disconnect()` removes `token.json`
- [x] **Step 2:** Run `$T`. Expected: FAIL.
- [x] **Step 3: Implement.** `state` from `crypto.randomBytes(32)`, one outstanding value, compared then cleared. Refresh when expiry is under 60 s away. Accept `installed` or `web` credentials. Never log codes or tokens.
- [x] **Step 4:** Run `$T`. Expected: PASS.
- [x] **Step 5: Commit** `git add auth.js tests/auth.test.js && git commit -m "feat: web OAuth flow"`

### Task 6A: Restructure into folders (next, before Task 7)

Added after Task 6. Moves only: no behavior change.

**Layout:**

```
src/
  server/   config.js, scheduler.js   (server.js arrives in Task 7)
  google/   auth.js, health-client.js
  sync/     sync.js
  store/    db.js
  core/     scoring.js, baselines.js, insights.js, dates.js
public/     index.html, styles.css, renderer.js
scripts/    (Task 9)
tests/      same sub-folders as src/
docs/images/preview.png
```

The store folder is not called `data` because `.gitignore` ignores every `data/` directory.
`main.js` and `preload.js` stay at the root until Task 8 deletes them.

- [x] **Step 1:** Run `$T`. Expected: 70 pass.
- [x] **Step 2:** Move one folder at a time with `git mv` (store, core, google, sync, server), update `require` paths, and run `$T` after each. Expected: 70 pass, assertions unchanged.
- [x] **Step 3:** Move the three page files to `public/` and `preview.png` to `docs/images/`; update the README image link.
- [x] **Step 4:** Run `$T`, then check that `git ls-files '*.js'` lists no root file except `main.js` and `preload.js`.
- [x] **Step 5: Commit** `refactor: organise source into folders`

---

### Task 7: HTTP server

**Files:** Create `src/server/server.js`; Modify `package.json` (`"start": "node src/server/server.js"`, `"main": "src/server/server.js"`); Test `tests/server/server.test.js`

**Interfaces:**
- Consumes: `loadConfig`, `getStore`, `createAuth`, `createScheduler`, `runSync`, `getCachedInsights`, `getTrends`
- Produces: `createServer({config, store, auth, scheduler, publicDir}) -> http.Server`. Routes:
  - `GET /api/status` → `{hasCredentials, connected, needsReconnect, running, lastSyncAt, lastError, failed}`
  - `GET /api/insights?days=` → `{success:true, data}` (`data` null when empty)
  - `GET /api/trends?days=` → `{success:true, data}`
  - `POST /api/sync` → `{success, message?}` after the run finishes
  - `GET /api/auth/start` → `{success:true, url}`
  - `GET <callbackPath>?code&state` → 302 to `/`
  - `POST /api/auth/complete {url}`, `POST /api/auth/disconnect`

**Security flag:** `security`

**Does NOT cover:** authentication, TLS, DNS-rebinding protection (spec §8).

- [x] **Step 1: Failing tests** on an ephemeral port with fake `auth` and `scheduler`:
  - each POST route without `application/json` → 415 and no side effect
  - no response carries `access-control-allow-origin`
  - `GET /../db.js`, `/%2e%2e/auth.js`, `/data/token.json` → 404
  - `days=abc`, `0`, `100000` → treated as 30, 30, 3650
  - callback with a rejecting `handleCallback` → 400 text page that does not echo the query string
  - callback success → 302 and `scheduler.runNow` called without awaiting it
  - custom `callbackPath` `/callback` is routed
  - body over 10 KB → 413; invalid JSON → 400
  - `POST /api/sync` when disconnected → `{success:false}` and no run
  - an internal throw → 500 `{success:false, message}`; server keeps serving
- [x] **Step 2:** Run `$T`. Expected: FAIL.
- [x] **Step 3: Implement.** Static files from a fixed map: `/`, `/styles.css`, `/renderer.js`, `/api.js`. Under `require.main === module`: build the real parts and start the scheduler. Its `run` is a no-op when not connected or `needsReconnect`, otherwise `runSync({store, accessToken: await auth.getAccessToken(), health, timeZone: config.timeZone})`. A bad config prints the message and exits 1.
- [x] **Step 4:** Run `$T`. Expected: PASS.
- [x] **Step 5: Commit** `git add src/server/server.js tests/server/server.test.js package.json && git commit -m "feat: HTTP server and API"`

### Task 8: Browser UI

**Files:** Modify `public/{index.html,styles.css,renderer.js}`; Create `public/api.js`; Delete `main.js`, `preload.js`; Modify `package.json` (remove `devDependencies.electron`); Test `tests/public/api.test.js`

**Interfaces:**
- Consumes: Task 7 routes
- Produces: `window.healthAPI` = `{status(), getCachedInsights({days}), getInsights({days}), getTrends({days}), startAuth(), completeAuth(url), logout()}`; `api.js` also exports `createApi(fetchFn)` when `module` exists

**Security flag:** `security`

**Does NOT cover:** tabs and new views (phase 4).

- [x] **Step 1: Failing tests** with a fake `fetch`: `getInsights({days:7})` POSTs `/api/sync` with JSON content type and then GETs `/api/insights?days=7`; if sync returns `{success:false, message:'m'}` it returns that; a rejected fetch returns `{success:false, message}`.
- [x] **Step 2:** Run `$T`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - Load `api.js` before `renderer.js`.
  - Page load and range changes call only `getCachedInsights` and `getTrends`; only the button syncs. Button text `Refresh now`.
  - While `status().running`, or connected with no data yet, show "Updating…" and poll status every 5 s, then repaint. Otherwise poll every 60 s and repaint when `lastSyncAt` changes.
  - Connect opens a dialog (reuse the `.modal` styles): a link to the `startAuth()` URL plus a field to paste the redirect URL into `completeAuth`.
  - Banners: no credentials → "Add credentials.json to the data folder"; `needsReconnect` → "Google connection expired. Reconnect." with the dashboard still visible; `failed.length` → "Some data could not be updated: <names>".
  - Remove the raw JSON `<details>` panel and `set-theme` call. Remove all `-webkit-app-region` rules; header padding becomes `0 20px`.
  - Keep the CSP meta tag; add no inline script or style.
- [x] **Step 4:** Run `$T`. Expected: PASS. Then `grep -rn "electron\|ipcRenderer\|app-region\|raw-json" --include=*.js --include=*.html --include=*.css --exclude-dir=node_modules .` prints nothing.
- [x] **Step 5:** Refresh the lockfile: `docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/app -w /app node:24-slim npm install`.
- [x] **Step 6: Commit** `git add -A public main.js preload.js package.json package-lock.json tests/public/api.test.js && git commit -m "feat: browser dashboard, remove Electron"`

### Task 9: Docker, probe, README and real-account check

**Files:** Create `Dockerfile`, `compose.yml`, `.dockerignore`, `scripts/probe.js`; Modify `README.md`; Test `tests/scripts/probe.test.js`

**Interfaces:**
- Consumes: `createAuth`, `loadConfig`, `request`
- Produces: `redact(value) -> value` and fixtures in `data/probe/<name>.json` for phase 2

**Security flag:** `security`

- [x] **Step 1: Failing test:** `redact({a:'me@x.com', n:72.4, d:[{deviceId:'abc'}]})` returns the same keys and array lengths, strings replaced by `'x'` except ISO dates/timestamps and ALL_CAPS enums, numbers replaced by `1`.
- [x] **Step 2:** Run `$T`. Expected: FAIL.
- [x] **Step 3: Implement `scripts/probe.js`.** For each of `heart-rate`, `steps`, `oxygen-saturation`, `daily-sleep-temperature-derivations`, `weight`, `height`, `sleep`, `daily-heart-rate-variability`, `electrocardiogram`, `irregular-rhythm-notification` (list, `pageSize=3`), `distance`, `total-calories`, `sedentary-period` (dailyRollUp, last 2 days), `/v4/users/me/pairedDevices`, `/v4/users/me/settings`: write the redacted response or error status and message. Print one OK/FAIL line per item.
- [x] **Step 4:** Write the deployment files:

```dockerfile
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY scripts ./scripts
ENV HOST=0.0.0.0 PORT=8080 DATA_DIR=/data
USER node
EXPOSE 8080
CMD ["node", "src/server/server.js"]
```

```yaml
services:
  health:
    build: .
    user: "${UID:-1000}:${GID:-1000}"
    ports: ["127.0.0.1:8080:8080"]
    volumes: ["./data:/data"]
    environment:
      TZ: ${TZ:-}
      OAUTH_REDIRECT_URI: ${OAUTH_REDIRECT_URI:-http://localhost:8080/oauth/callback}
    restart: unless-stopped
```

`.dockerignore`: `node_modules`, `data`, `.git`, `docs`, `tests`, `credentials.json`, `token.json`, `session-log.md`.

- [x] **Step 5:** Replace the README's Run, Appearance title-bar text and Architecture table, and add the scope, with: `mkdir -p data`, put `credentials.json` in `data/`, `docker compose up -d --build`; Desktop client for localhost, Web application client with the exact redirect URL for a custom domain; add scopes `googlehealth.settings.readonly`, `googlehealth.ecg.readonly` and `googlehealth.irn.readonly`; publish the Google app to Production (Testing tokens expire in 7 days); `"8080:8080"` to expose on the LAN; no authentication, so use Cloudflare Access with a tunnel; tests via `$T`.
- [x] **Step 6:** Run `$T` (PASS), then `docker compose up -d --build && curl -s localhost:8080/api/status`. Expected without credentials: `"hasCredentials":false`. `docker compose run --rm health ls /app` shows no `credentials.json`, `token.json` or `data`.
- [x] **Step 7: Commit** `git add Dockerfile compose.yml .dockerignore scripts tests/scripts/probe.test.js README.md && git commit -m "feat: docker deployment and API probe"`
- [ ] **Step 8: Real-account check (needs the user).** Connect, wait for sync, then confirm: today's steps appear and match the Fitbit app; last night's sleep is on today's date; Refresh now works; `docker compose restart` keeps data and connection. Run `docker compose exec health node scripts/probe.js` and report every FAIL line. If today's steps are missing or doubled, fix the roll-up range from Task 4.
