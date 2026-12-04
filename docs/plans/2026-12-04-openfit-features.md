# openfit Features Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-optimized:subagent-driven-development (recommended) or superpowers-optimized:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the openfit features the user picked: more detail from stored data, new fields, average comparison, a global date and demo mode.

**Architecture:** Existing flow stays: `src/google` parses, `src/sync` stores into SQLite, `src/core` builds view payloads, `public/` draws them. New logic goes in `src/core/compare.js` and `src/demo/seed.js`; the date is one optional `date` query parameter.

**Tech Stack:** Node >= 22.16, `node:test`, `node:sqlite`, plain browser JS and SVG.

**Spec:** `docs/specs/2026-12-04-openfit-features-design.md`

**Assumptions:**
- Assumes `daily-vo2-max` and the `body-fat` daily rollup answer under the existing scopes. If Google refuses them, the cards stay empty.
- Assumes daily records are whole JSON objects, so new fields need no table change.

## Global Constraints
- Write a failing test first. Tests never call Google.
- No inline scripts or styles (strict CSP). No new dependencies. No new OAuth scope.
- A missing value is absent, never zero or a default.
- A new page file goes in `STATIC_FILES` in `src/server/config.js`.
- Subagents: Sonnet or below only.
- Work on branch `openfit-features`. Leave the user's uncommitted `.gitignore` change and `session-log.md`, `state.md` out of commits.
- Tests run in Node 24 Docker (the host Node is too old). `TEST <files>` below means:
  `docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/app -w /app node:24-slim node --test <files>`
  With no files it runs the whole suite. "Fails" before implementing, "passes" after.

## Review Focus
- Upgrading an install whose history fetch is half done: refetch covers only what was fetched, once (Task 6).
- A picked date before any data, or between two records: empty states, no later values, no crash (Task 9).
- Today's partial step count compared with full days: marked "so far" (Task 8).
- An account with body fat but no weight: Body tab still shows it (Task 7).
- A workout with zero or missing distance: pace is "—", never `Infinity` (Task 1).

---

## Phase 1

### Task 1: Workout steps and pace
**Files:** Modify `public/charts.js`, `public/tabs/training.js`; Test `tests/public/charts.test.js`, `tests/public/tabs.test.js`
**Interfaces:** Consumes nothing. Produces `UI.paceText(workout): string` (reads `distanceM`, `activeMin`, `durationMin`).
**Security flag:** none
**Does NOT cover:** pace in miles; hiding pace for activity types where it means little.

- [x] Failing tests:
```js
test('pace is active minutes per km, else duration', () => {
  assert.equal(UI.paceText({ distanceM: 5000, activeMin: 28, durationMin: 40 }), '5:36 /km');
  assert.equal(UI.paceText({ distanceM: 2000, durationMin: 11 }), '5:30 /km');
  for (const w of [{ distanceM: 0, durationMin: 10 }, { durationMin: 10 }, { distanceM: 100 }]) assert.equal(UI.paceText(w), '—');
});
```
  In `tabs.test.js`, render training with a workout `{ id: 'a', start: '2026-06-01T10:00:00Z', distanceM: 5000, activeMin: 28, steps: 6100 }` and assert the text matches `/Steps/`, `/Pace/`, `/5:36 \/km/`.
- [x] `TEST tests/public/charts.test.js tests/public/tabs.test.js` fails.
- [x] Implement `paceText` (round total seconds before splitting) and add `Steps`, `Pace` columns after `Distance`.
- [x] Same command passes. Commit `feat: show steps and pace for workouts`.

### Task 2: Activity intensity and zone minutes
**Files:** Modify `public/tabs/activity.js`; Test `tests/public/tabs.test.js`
**Interfaces:** Consumes metric rows `activeMinutes: {LIGHT,MODERATE,VIGOROUS}`, `azmTotal`. Produces nothing.
**Security flag:** none
**Does NOT cover:** activity levels other than these three; the per-zone split (on Training).

- [x] Failing test: render the activity tab with `metrics: [{ date: '2026-06-01', activeMinutes: { LIGHT: 30, MODERATE: 12, VIGOROUS: 5 }, azmTotal: 22 }], heat: []`; assert text matches `/Active minutes by intensity/`, `/Light/`, `/Vigorous/`, `/Active zone minutes/`.
- [x] `TEST tests/public/tabs.test.js` fails.
- [x] Add two `barCard`s: "Active minutes by intensity" (series Light `c-light`, Moderate `c-warn`, Vigorous `c-hr`, `pick: r => r.activeMinutes?.LIGHT` etc.) and "Active zone minutes" (`c-load`, `r.azmTotal`). Add `azmTotal` to the tab's `has` check. The existing "Active and sedentary time" card stays.
- [x] Passes. Commit `feat: chart activity intensity and zone minutes`.

### Task 3: Time awake and awakenings
**Files:** Modify `public/tabs/sleep.js`; Test `tests/public/tabs.test.js`
**Interfaces:** Consumes `night.stages.AWAKE` (minutes), `sleep.timeline: [{type,start,end,minutes}]`. Produces nothing.
**Security flag:** none
**Does NOT cover:** nights without stages (both stats are omitted).

- [x] Failing test: render the sleep tab with a latest night whose `stages` is `{ AWAKE: 25, LIGHT: 300 }` and a timeline with two `AWAKE` entries; assert `/Time awake/` with `25`, and `/Awakenings/` followed by `2`. A second render with `timeline: []` and `stages: {}` must match neither label.
- [x] `TEST tests/public/tabs.test.js` fails.
- [x] Add the two `UI.stat`s to `nightCard`: awakenings is the count of `AWAKE` timeline entries.
- [x] Passes. Commit `feat: show time awake and awakenings`.

## Phase 2

### Task 4: Parse and store HRV, SpO₂ and sleep extras
**Files:** Modify `src/google/health-client.js` (`shapeDailySeries`, its `hrv`/`spo2` calls), `src/google/parsers.js` (`sleepSession`), `src/sync/sync.js` (`buildRecords`, `sleepFields`), `src/core/queries.js` (`nightsOf`), `src/core/export.js` (sleep columns); Test `tests/google/health-client.test.js`, `tests/sync/sync.test.js`, `tests/core/queries.test.js`, `tests/core/export.test.js`
**Interfaces:** Produces daily fields `hrvDeepRmssd`, `hrvEntropy`, `nonRemHr`, `spo2Low`, `spo2High`, `sleepToSleepMin`, `sleepAfterWakeMin`; session and night fields `toSleepMin`, `afterWakeMin`; dashboard series points may carry `extra: object`.
**Security flag:** none
**Does NOT cover:** SpO₂ standard deviation; stored sessions from before (Task 6 refetches them).

- [x] Failing tests:
  - `parsers.sleepSession` with `summary: { minutesToFallAsleep: '12', minutesAfterWakeUp: '0' }` gives `toSleepMin === 12`, `afterWakeMin === 0`; without `summary` both are `null`.
  - `getDashboard` with a fake HRV point `{ averageHeartRateVariabilityMilliseconds: 40, deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds: 55, entropy: 2.5, nonRemHeartRateBeatsPerMinute: '52' }` gives `extra` deepEqual `{ hrvDeepRmssd: 55, hrvEntropy: 2.5, nonRemHr: 52 }`; an SpO₂ point with bounds 94 and 99 gives `{ spo2Low: 94, spo2High: 99 }`; absent inputs give no keys.
  - `buildRecords` copies those keys into the date's record.
  - `nightsOf` (through `sleepView`) returns `toSleepMin`, `afterWakeMin` for the main sleep.
  - Sleep CSV header contains `toSleepMin,afterWakeMin`.
- [x] `TEST tests/google/health-client.test.js tests/sync/sync.test.js tests/core/queries.test.js tests/core/export.test.js` fails.
- [x] Implement: `shapeDailySeries(r, key, extract, unit, extras)` where `extras(v)` returns an object; drop its null entries (use `parsers.num`). `buildRecords` spreads `p.extra`. `sleepFields` adds `sleepToSleepMin: s.toSleepMin ?? null`, `sleepAfterWakeMin: s.afterWakeMin ?? null`.
- [x] Passes. Commit `feat: store HRV, SpO2 and sleep detail`.

### Task 5: Fetch device VO₂ max and body fat
**Files:** Modify `src/google/parsers.js`, `src/google/health-client.js` (`createFetchers`), `src/sync/sync.js` (`syncExtras`), `src/sync/backfill.js` (`EXTRAS`); Test `tests/google/health-client.test.js`, `tests/sync/sync.test.js`, `tests/sync/backfill.test.js`
**Interfaces:** Produces `fetchers.vo2Max(from, to) -> [{date, vo2MaxDevice}]`, `fetchers.bodyFat(from, to) -> [{date, bodyFatPct}]` (dates, `to` exclusive); extras named `vo2Max`, `bodyFat`.
**Security flag:** none
**Does NOT cover:** running VO₂ max; individual body fat readings.

- [x] Failing tests:
  - `vo2Max` lists `daily-vo2-max` filtered on `daily_vo2_max.date`; a point `{ dailyVo2Max: { date: {year:2026,month:6,day:1}, vo2Max: 42.5 } }` gives `[{ date: '2026-06-01', vo2MaxDevice: 42.5 }]`; one without `vo2Max` is dropped.
  - `bodyFat` posts a daily rollup for `body-fat`; `{ civilStartTime: { date }, bodyFat: { bodyFatPercentageAvg: 18.44 } }` gives `bodyFatPct: 18.4`; a point without it is dropped.
  - `runSync` merges both into daily records; body fat is asked from `today - 89`. A 403 on one lists its name in `failed` and still advances `lastSyncedDate`.
  - A backfill daily chunk calls both.
- [x] `TEST tests/google/health-client.test.js tests/sync/sync.test.js tests/sync/backfill.test.js` fails.
- [x] Implement: pure parsers `deviceVo2(point)`, `bodyFatDay(point)`; body fat uses `dailyRollUpRange`. Add both to `syncExtras` and `EXTRAS` with `mergeDaily`. Add the two fetchers to the existing fake clients in the tests.
- [x] Passes. Commit `feat: fetch Google VO2 max and body fat`.

### Task 6: One-time refetch of older history
**Files:** Modify `src/sync/backfill.js`; Test `tests/sync/backfill.test.js`
**Interfaces:** Consumes extras `vo2Max`, `bodyFat` (Task 5). Produces sync state `fieldsVersion: 1` and `backfill.missed[name].refetch: true`.
**Security flag:** none
**Does NOT cover:** intraday streams; dates below the daily cursor (the normal fetch gets them with the new parsers).

- [x] Failing tests (use the file's `fakeHealth`, `step`, `drain`):
```js
test('an upgraded install refetches fetched history once, not reported as refused', async () => {
  const s = freshStore();
  s.setSyncState({ backfill: { daily: { cursor: '2026-05-01' } } });
  const health = fakeHealth();
  await step(s, health);
  assert.equal(s.getSyncState().fieldsVersion, 1);
  assert.deepEqual(Object.keys(cursors(s).missed).sort(), ['bodyFat', 'hrv', 'vo2Max']);
  assert.equal(cursors(s).missed.hrv.from, '2026-05-01');
  assert.equal(backfillProgress(s, { target: '2026-04-01', today: '2026-06-22' }).refused, undefined);
  await drain(s, health);
  assert.deepEqual(cursors(s).missed, {});
});
```
  Also: a store with no `backfill` state gets `fieldsVersion: 1` and no `missed`; after one chunk of a multi-chunk refetch the entry still has `refetch: true`; a refetch type Google then refuses for its whole pass shows up in `refused`.
- [x] `TEST tests/sync/backfill.test.js` fails.
- [x] Implement `queueRefetch(store, today)`, called at the start of `backfillStep`. Range `{ from: daily cursor, to: addDays(today, 1) }`, only if the cursor is `<= today`; hull with an existing entry. `hrv` alone covers HRV, SpO₂ and sleep, because retrying it stores the whole dashboard. In `retryMissed` keep `refetch` while the pass continues (the `at` save) and in the failure save; drop it from the final `left` entry. `backfillProgress` skips entries with `refetch`.
- [x] Passes. Commit `feat: refetch history for the new fields`.

### Task 7: Show the new fields
**Files:** Modify `public/tabs/sleep.js`, `public/tabs/recovery.js`, `public/tabs/training.js`, `public/tabs/body.js`, `src/core/queries.js` (`bodyView`, `trainingView`); Test `tests/public/tabs.test.js`, `tests/core/queries.test.js`
**Interfaces:** Consumes Task 4 and 5 fields. Produces `bodyView().bodyFat: [{date, pct}]`; training rows `vo2Device: number|null`.
**Security flag:** none
**Does NOT cover:** Home; Info page entries (these are Google's values, not app scores).

- [x] Failing tests:
  - `bodyView` returns body fat from daily records within the range; `trainingView` rows carry `vo2Device`.
  - Sleep latest night with `toSleepMin: 12, afterWakeMin: 3` shows "Time to fall asleep" and "In bed after waking"; nulls show neither.
  - Recovery, with `api.getTrends` rows holding the HRV fields and bounds, shows "Deep-sleep HRV", "Non-REM heart rate", "HRV entropy", "SpO₂ range".
  - Training shows "VO₂ max (Google)" with the newest non-null `vo2Device` and its date, even without the app's estimate.
  - Body with `weight: []` and one `bodyFat` entry shows "Body fat" and not the "No weight recorded" empty state.
- [x] `TEST tests/public/tabs.test.js tests/core/queries.test.js` fails.
- [x] Implement. Recovery `load` fetches `getCachedInsights` and `getTrends`; reuse `metricChart` (series newest first) and, for the range, `UI.lineChart` with `band: { name: 'Range', low, high }` around the average. Body returns early only when both weight and body fat are empty. Each missing series uses `UI.emptyCard`.
- [x] Passes. Commit `feat: show the new health detail`.

## Phase 3

### Task 8: Compare to your average
**Files:** Create `src/core/compare.js`, `tests/core/compare.test.js`; Modify `src/core/insights.js`, `public/tabs/home.js`, `tests/public/tabs.test.js`
**Interfaces:** Produces `compare(records, date, needMin) -> { date, steps, sleep, restingHr, headline }`, each metric `{ current, average, difference, count }` (`average`/`difference` null when `count < 3`), `headline: string|null`. `getCachedInsights().compare`, null without a dashboard.
**Security flag:** none
**Does NOT cover:** other metrics; goals; more than one headline.

- [x] Failing tests: fields are `steps`, `sleepAsleepMin`, `restingHr`; window is the 7 calendar days before `date`, excluding it. Assert: 2 days of data gives `average: null`; a record 8 days back is ignored; need 480 with asleep 420 gives headline `You slept 1h below your sleep need.`; 421 gives none; resting HR 4 above a 4-day average gives `Resting heart rate is 4 bpm above your 7-day average.`; 3 days, or 3.9 bpm, gives none; both true gives the sleep one; no record for `date` gives null `current` and no headline. Home test: shows "vs your 7-day average", the headline, and "so far" only when `compare.date` is today.
- [x] `TEST tests/core/compare.test.js tests/public/tabs.test.js` fails.
- [x] Implement; `date` is the dashboard's end date, `needMin` is `sleepNeedBaseMinutes`. Duration text is `1h` or `1h 15m`. Home adds a "Compared with your average" section after the scores.
- [x] Passes. Commit `feat: compare Home metrics with your 7-day average`.

### Task 9: A `date` parameter on the server
**Files:** Modify `src/server/server.js`, `src/core/insights.js`, `src/core/queries.js`, `src/store/db.js` (`getWorkouts`, `countWorkouts`); Test `tests/core/queries.test.js`, `tests/core/insights.test.js`, `tests/server/views.test.js`
**Interfaces:** Consumes `compare` (Task 8). Produces optional `?date=YYYY-MM-DD` on `/api/insights`, `/api/trends`, `/api/sleep`, `/api/heatmap`, `/api/body`, `/api/training`, `/api/workouts`; view functions take `date` (null = latest); `getWorkouts({limit, offset, before})`, `countWorkouts(before)` with `before` an ISO instant.
**Security flag:** security
**Does NOT cover:** export, heart rhythm and its notice, `/api/status`.

- [x] Failing tests: seed daily, scores, sleep, workouts, body and step samples on `2026-06-01`, `06-05`, `06-10`. For `date=2026-06-07` every listed route returns nothing dated after `06-07` (check `JSON.stringify` of `data` has no `2026-06-10`, leaving out `meta.generatedAt` and `sync`); `scores.date` is `06-05`; ranges end on `06-07`; the workout total is 2. For `date=2026-01-01` every route answers 200 with empty data. A heart rhythm notice is unchanged by `date`. `date=junk` and `date=2026-02-30` are 400. No `date` behaves as before.
- [x] `TEST tests/core/queries.test.js tests/core/insights.test.js tests/server/views.test.js` fails.
- [x] Implement: `latestDate(store, zone, asOf)` returns `asOf` when it is earlier than the newest data date. Filter every "all rows" read by it: `buildDashboardFromStore`, `cachedScores`, `getTrends`, `bodyView` (weight, height, body fat), `trainingView`. Workouts use `before = dayBounds(date, zone)[1]`. Server validates with the existing `parseDate`.
- [x] Passes. Commit `feat: view stored data as of any day`.

### Task 10: Date control on the page
**Files:** Modify `public/index.html`, `public/styles.css`, `public/api.js`, `public/renderer.js`, `public/tabs/{home,sleep,recovery,training,activity,day,body}.js`; Test `tests/public/api.test.js`, `tests/public/tabs.test.js`, `tests/public/renderer.test.js`
**Interfaces:** Consumes Task 9. Produces tab context `date: string|null`, `setDate(next: string|null)`; api getters accept `date` and add `&date=` only when set.
**Security flag:** none
**Does NOT cover:** keeping the date across reloads or in the address.

- [x] Failing tests: `getSleep({ days: 7, date: '2026-06-07' })` calls `/api/sleep?days=7&date=2026-06-07`, without `date` the URL is unchanged (same for each getter above). Each tab's `load` passes `ctx.date`. Day tab: Previous twice calls `setDate` ending at two days earlier; its two existing picker tests are rewritten around `ctx.date`/`setDate`. Renderer: choosing `#date-input` reloads with the date, `#date-latest` clears it, a future date is ignored.
- [x] `TEST tests/public/api.test.js tests/public/tabs.test.js tests/public/renderer.test.js` fails.
- [x] Implement: header gets `<input type="date" id="date-input" aria-label="Day shown">` and `<button class="btn-ghost" id="date-latest">Latest</button>` (disabled when no date). Renderer holds `date`, includes it in `viewKey()` and the `range` string. Day drops its own `chosen`/`key`; it shows `ctx.date || latest`. Training resets its workout page to 0 when the date changes. The score info dialog asks for the shown date; settings does not.
- [x] Passes. Commit `feat: pick the day the dashboard shows`.

## Phase 4

### Task 11: Demo mode
**Files:** Create `src/demo/seed.js`, `src/demo/demo.js`, `tests/demo/demo.test.js`; Modify `src/server/config.js`, `src/server/server.js`, `public/renderer.js`, `tests/server/config.test.js`, `tests/public/renderer.test.js`
**Interfaces:** Consumes `recomputeAll`, store upserts. Produces `config.demo: boolean`; `seedDemo(store, { now, timeZone })`; `demoServices()` returning `{ store, auth, scheduler }` on a new `fs.mkdtempSync` folder; `/api/status.demo`.
**Security flag:** security
**Does NOT cover:** switching modes without a restart; removing the temp folder after a crash.

- [x] Failing tests:
  - `loadConfig({})` has `demo: false`; `DEMO: 'true'` is true; `DEMO: 'yes'` throws `DEMO must be true or false`.
  - `seedDemo` fills 90 days: every table in `TABLES` except `irn` has rows, `irn` is empty, daily records include all Phase 2 fields, the same `now` gives identical `exportAll()` apart from `sync`, and no ECG result is `ATRIAL_FIBRILLATION`.
  - `demoServices()` never touches `DATA_DIR`: with `DATA_DIR` pointing at a missing folder it is still missing afterwards.
  - Server with `DEMO=true`: status has `demo: true`, `connected: true`, `backfill.done: true`; `POST /api/sync`, `/api/auth/complete`, `/api/auth/disconnect`, `/api/backup`, and `GET /api/auth/start`, `/api/backup/download` answer `success: false` with `Not available in demo mode`.
  - Page: with `status.demo`, a banner "Demo mode: this is made-up data." and `login-btn`, `logout-btn`, `refresh-btn`, `backup-now` and `backup-download` hidden; `export-btn` stays.
- [x] `TEST tests/demo/demo.test.js tests/server/config.test.js tests/public/renderer.test.js` fails.
- [x] Implement: deterministic generator (a small seeded PRNG, no `Math.random`); set `sync.lastSyncAt` to `now` and `timeZone`. In `main()`, branch before `getStore` so demo never calls it with `config.dataDir`, never creates the nightly schedule or runs `backups.cleanup()` on the real folder. Export of data stays available.
- [x] Passes. Commit `feat: add demo mode with made-up data`.

### Task 12: Docs and checks
**Files:** Modify `README.md`, `docs/how-it-works.md`, `docs/google-health-api.md`, `.env.example`

- [x] README settings table, add row: ``| `DEMO` | `false` | `true` shows made-up data; Google sync and backups are off |``. Update the tab table for the new content and the date control.
- [x] how-it-works: add the one-time refetch under Sync, and the two headline rules and 7-day average under a "Comparison" heading.
- [x] google-health-api: add `daily-vo2-max` (list) and `body-fat` (dailyRollUp) to the unverified list.
- [ ] `.env.example`: append `DEMO=false` with the comment `# true shows made-up data without Google`. A hook blocks reading env files; if it also blocks the edit, do not work around it, ask the user to add the lines.
- [x] `TEST` (whole suite) passes.
- [x] Browser check: run with `DEMO=true`, open every tab in light and dark, pick a past date, confirm no console errors.
- [x] Commit `docs: describe the new views and demo mode`.
