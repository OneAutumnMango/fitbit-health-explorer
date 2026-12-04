# Analytics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers-optimized:subagent-driven-development (recommended) or superpowers-optimized:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add three new Google data types, sleep timing cards, a vitals watch, a Trends tab with weekday stats, and work days in Settings.
**Architecture:** New data follows the existing path (parser → fetcher → sync/backfill → store). Each analysis is a pure module in `src/core/`, served by the existing JSON views and drawn by the tab scripts.
**Tech Stack:** Node ≥ 22.16, `node:sqlite`, `node --test`, plain browser JavaScript, Playwright.
**Spec:** `docs/specs/2026-12-04-analytics-design.md`
**Assumptions:**
- Field names match Google's discovery schema; parsers return `null`/skip if they do not, and nothing is shown.
- Work days repeat weekly; will NOT work for shift or rotating rosters.

## Global Constraints
- A failing test first. Tests never call Google.
- No inline scripts or styles (strict CSP). A new page file goes in `STATIC_FILES` in `src/server/config.js`.
- A missing input gives no value, never zero or a default.
- Everything follows the header date (`date` null = latest) and reads nothing after it.
- Every new analysis has an Info entry (label, limits, numbered references) and an empty state saying how many more days or nights it needs.
- Every new card has demo data and `e2e/smoke.spec.js` `EXPECTED` is updated with it.
- No new OAuth scope, no new dependency.
- Tests run in Node 24 (host is 18): `docker run --rm -v "$PWD":/app -w /app node:24 node --test` (below: `NT`). Lint: `npm run lint`, in the same image; warnings fail.

## Review Focus
- Bedtimes either side of midnight, and a DST change, must average on local clock time (Task 6).
- `workDays` empty or all seven: no jetlag value, no crash, a card that says why (Task 6).
- Old data (nothing for days) must not leave a vitals notice on Home (Task 8).
- A date with only naps, or several sessions, must not count a nap as a bedtime (Tasks 6, 10).
- Upgrading from any earlier version queues every refetch it has not had (Task 2).

---

### Task 1: Parse and store the new data

**Files:** Modify `src/google/parsers.js`, `src/store/db.js`. Test `tests/google/health-client.test.js`, `tests/store/db.test.js`.

**Interfaces:**
- Consumes: `isoDate`, `num`, `civilToISO`.
- Produces:
  - `parsers.respiratorySleep(point) -> {date, respSleep:{full,deep,light,rem}} | null` (missing stage = null; needs full)
  - `parsers.hrvSample(point) -> {ts, rmssd, sdnn} | null` (needs ts and at least one value)
  - `parsers.hrZones(point) -> {date, hrZones:{light?:{min,max},moderate?,vigorous?,peak?}} | null`
  - `parsers.zoneTimeDay(point) -> {date, zoneMin:{light,moderate,vigorous,peak}} | null` (absent zone = null)
  - `store.upsertHrvSamples(rows)`, `store.getHrvSamples(from, to)`; sample kind `'hrvSample'` for `newestSample`/`oldestSample`/`getSamplePage`

**Security flag:** `none`
**Does NOT cover:** unknown zone enum values (ignored).

Input fields: `respiratoryRateSleepSummary.{sampleTime.civilTime.date, fullSleepStats|deepSleepStats|lightSleepStats|remSleepStats .breathsPerMinute}`; `heartRateVariability.{sampleTime.physicalTime, rootMeanSquareOfSuccessiveDifferencesMilliseconds, standardDeviationMilliseconds}`; `dailyHeartRateZones.{date, heartRateZones[].{heartRateZoneType, minBeatsPerMinute, maxBeatsPerMinute}}` (int64 strings); rollup `timeInHeartRateZone.timeInHeartRateZones[].{heartRateZone, duration}` (`"600s"` → 10 minutes). Note `heartRateZone`, not `heartRateZoneType`, in the rollup.

- [x] **Step 1: Failing tests**: one per parser with the shapes above: asserts `zoneMin` `{light:10, moderate:null, vigorous:null, peak:null}` for one LIGHT `"600s"`; `hrZones.light` `{min:100,max:120}` from strings; each returns null for `{}`. Store: two upserts of the same `ts` leave one row with the later values; `store.hasData()` is true with only HRV samples; `reset()` removes them.
- [x] **Step 2:** `NT tests/google/health-client.test.js tests/store/db.test.js` → FAIL (not a function).
- [x] **Step 3: Implement.** Table `intraday_hrv (ts TEXT PRIMARY KEY, rmssd REAL, sdnn REAL)`; add to `TABLES`, `SAMPLES` (`hrvSample`, second precision, like `spo2`, including in `getSamplePage`) and `exportAll` (`intradayHrv`).
- [x] **Step 4:** same command → PASS.
- [x] **Step 5:** `git commit -m "feat: parse and store sleep breathing rate, HRV samples and heart rate zones"`

### Task 2: Fetch, backfill and probe

**Files:** Modify `src/google/health-client.js`, `src/sync/sync.js`, `src/sync/backfill.js`, `scripts/probe.js`, `docs/specs/2026-12-04-analytics-design.md`. Test `tests/google/fetch.test.js`, `tests/sync/sync.test.js`, `tests/sync/backfill.test.js`, `tests/scripts/probe.test.js`.

**Interfaces:**
- Consumes: Task 1.
- Produces: fetchers `hrvSamples(fromInstant, toInstant)`, `respiratorySleep(from, to)`, `hrZones(from, to)`, `zoneTime(from, to)` (dates, end exclusive). Daily record fields `respSleep`, `hrZones`, `zoneMin`.

**Security flag:** `none`
**Does NOT cover:** reconciling zones from other sources.

- [x] **Step 1: Failing tests**
  - `hrvSamples` requests `heart-rate-variability` with the wearables family and filter `heart_rate_variability.sample_time.physical_time`.
  - `respiratorySleep`: family wearables, filter `respiratory_rate_sleep_summary.sample_time.physical_time` between UTC midnights; two summaries on one date → the later `sampleTime.physicalTime` wins.
  - `hrZones`: filter `daily_heart_rate_zones.date`. `zoneTime`: dailyRollUp of `time-in-heart-rate-zone`, 20 days → two requests of at most 14.
  - Sync stores all four; a 403 on one leaves the others stored.
  - Backfill: HRV samples are their own stream `hrvSample` (the name `hrv` is already the dashboard type); `fieldsVersion` absent queues `hrv, vo2Max, bodyFat, respiratorySleep, hrZones, zoneTime`; `fieldsVersion: 1` queues only the last three; 2 queues nothing.
  - Probe targets include the four types (zones time under rollups).
- [x] **Step 2:** `NT tests/google tests/sync tests/scripts` → FAIL.
- [x] **Step 3: Implement.** Add to `createFetchers`; `INTRADAY` in `sync.js` gets `['hrvSamples','upsertHrvSamples','hrvSample','hrvSamples']`; `syncExtras` and backfill `EXTRAS` get the three daily tasks (`mergeDaily`); backfill `INTRADAY` gets `hrvSample`. `FIELDS_VERSION = 2` with `REFETCH = { 1: [...], 2: [...] }`, queueing versions above the stored one. In the spec, replace "All are read from `google-wearables` where the method allows." with "The two sample types are read from `google-wearables`, as other samples are."
- [x] **Step 4:** `NT` → PASS (update existing expectations of type lists).
- [x] **Step 5:** `git commit -m "feat: sync and backfill the new data types"`

### Task 3: Show and export the new data

**Files:** Modify `src/core/queries.js`, `src/core/export.js`, `src/demo/seed.js`, `public/tabs/sleep.js`, `public/tabs/recovery.js`, `public/tabs/training.js`, `public/renderer.js` (export dataset list, if listed in `public/index.html` edit there), `e2e/smoke.spec.js`. Test `tests/core/queries.test.js`, `tests/core/export.test.js`, `tests/demo/demo.test.js`, `tests/public/tabs.test.js`.

**Interfaces:**
- Consumes: Tasks 1-2.
- Produces: `sleepView(...)` adds `respSleep: [{date, full, deep, light, rem}]` and `hrvNight: [{ts, rmssd, sdnn}]` (samples within the latest main sleep); `trainingView` rows add `zoneMin` (object or null) and `hrZones` (object or null); export dataset `hrv-samples`, columns `ts, rmssd, sdnn`.

**Security flag:** `none`
**Does NOT cover:** HRV samples outside sleep (export only).

- [x] **Step 1: Failing tests**: view fields above; a past `date` excludes later rows; `exportChunks` of `hrv-samples` CSV header is `ts,rmssd,sdnn`; demo store has all four data kinds; tabs render cards titled `Breathing rate by sleep stage` (Sleep), `Overnight HRV` (Recovery, which also loads `api.getSleep`), `Time in Google’s heart rate zones` (Training, with the latest day's bpm bounds as text), and each shows an empty state with no data.
- [x] **Step 2:** `NT tests/core tests/demo tests/public` → FAIL.
- [x] **Step 3: Implement.** Line chart per stage; HRV curve as `lineChart({time:true, maxGap: 15*60000})` of RMSSD; stacked `barChart` for zones beside the existing zone card, which stays. `e2e` figures: sleep 5, recovery 10, training 5.
- [x] **Step 4:** `NT` and `npm run test:e2e` → PASS.
- [x] **Step 5:** `git commit -m "feat: show and export the new data"`

### Task 4: Work days setting and Settings sections

**Files:** Modify `src/store/db.js`, `src/server/server.js`, `public/index.html`, `public/renderer.js`, `public/styles.css`. Test `tests/server/server.test.js`, `tests/public/renderer.test.js`.

**Interfaces:**
- Produces: setting `workDays: number[]` (0 Sunday … 6), default `[1,2,3,4,5]`, in `GET/PUT /api/settings`.

**Security flag:** `security` (input validation)
**Does NOT cover:** holidays, rotating rosters.

- [x] **Step 1: Failing tests**: GET gives `[1,2,3,4,5]`; PUT `[]` and `[0,6]` are saved; PUT `[7]`, `[1,1]`, `[1.5]`, `"1"`, `null` are 400 and change nothing; the dialog has fieldsets with legends `About you`, `Activity`, `Sleep and schedule`; checkboxes `set-day-0`…`set-day-6` reflect the setting and are saved as a sorted array.
- [x] **Step 2:** `NT tests/server/server.test.js tests/public/renderer.test.js` → FAIL.
- [x] **Step 3: Implement.** Check: array, unique integers 0-6. Fieldsets hold the fields as the spec lists them; checkboxes shown Monday first. Dialog intro: "Used by the scores and sleep timing. Saving recalculates your history."
- [x] **Step 4:** same → PASS; check the dialog in both themes in a browser.
- [x] **Step 5:** `git commit -m "feat: add work days and group the settings"`

### Task 5: Circular clock statistics

**Files:** Create `src/core/clock.js`, `tests/core/clock.test.js`.

**Interfaces:**
- Produces: `clockMinutes(instant, timeZone) -> 0..1439`; `circularMean(minutes[]) -> 0..1439 | null`; `circularSd(minutes[]) -> number | null` (sample SD of differences from the circular mean, each wrapped to ±720; null under 2); `clockGap(a, b) -> 0..720`; `weekday(date) -> 0..6`.

**Security flag:** `none`

- [x] **Step 1: Failing tests**: `circularMean([1410, 30]) === 0`; `circularSd([1410, 30])` ≈ 42.43; `clockGap(1430, 20) === 30`; `clockMinutes('2026-03-29T01:30:00Z','Europe/London') === 150`; `weekday('2026-12-04') === 5`; empty and opposite inputs (`[0, 720]`) → mean null.
- [x] **Step 2:** `NT tests/core/clock.test.js` → FAIL.
- [x] **Step 3: Implement** the signatures (vector mean; null when the resultant length is below 1e-6).
- [x] **Step 4:** → PASS. **Step 5:** `git commit -m "feat: add circular clock statistics"`

### Task 6: Sleep timing calculations

**Files:** Create `src/core/sleep-timing.js`, `tests/core/sleep-timing.test.js`.

**Interfaces:**
- Consumes: Task 5; `addDays`.
- Produces: `sleepTiming(sessions, {date, workDays, needMin, timeZone}) -> { jetlag:{minutes, freeMid, workMid, freeNights, workNights}, spread:{onsetSdMin, wakeSdMin, nights}, debt:{minutes, days} }`. Values null below the minimum; counts always set. `sessions` are stored sessions with `date, start, end, asleepMin, nap`.

**Security flag:** `none`
**Does NOT cover:** naps as bedtimes; sleep after the `date`; shift work.

- [x] **Step 1: Failing tests**
  - Work nights 23:00–07:00, free 01:00–09:00 → `jetlag.minutes === 120`; a night is a work night when `weekday(session.date)` is in `workDays` (Friday night, ending Saturday, is free with the default).
  - 2 free nights → null (needs 3); 4 work nights → null (needs 5); `workDays: []` and all seven → null.
  - Spread null under 7 nights; identical nights → 0.
  - Debt: need 480, 10 dates of 420 and one of 600 → 600; naps on a date add to it; 9 dates → null; dates with no sessions add nothing.
  - Windows: a session 28 days before `date` is out of jetlag and spread, 14 days before is out of debt.
  - A nap-only date counts in debt, not in `nights`. With two non-nap sessions on a date, only `mainSleep` sets the times.
- [x] **Step 2:** `NT tests/core/sleep-timing.test.js` → FAIL.
- [x] **Step 3: Implement.** Use `mainSleep` from `../sync/sync`. Mid-sleep is the clock time of the instant halfway between start and end; values rounded to whole minutes.
- [x] **Step 4:** → PASS. **Step 5:** `git commit -m "feat: compute social jetlag, sleep spread and sleep debt"`

### Task 7: Sleep timing cards

**Files:** Modify `src/core/queries.js`, `public/tabs/sleep.js`, `public/info-content.js`, `e2e/smoke.spec.js` (only if figure counts change). Test `tests/core/queries.test.js`, `tests/public/tabs.test.js`, `tests/public/info-content.test.js`.

**Interfaces:**
- Consumes: `sleepTiming`, setting `workDays`.
- Produces: `sleepView(...)` adds `timing`; Info keys `socialJetlag`, `sleepSpread`, `sleepDebt`.

**Security flag:** `none`

- [x] **Step 1: Failing tests**: `timing` ignores the range selector (`days: 7` gives the same) and respects `date`; cards `Social jetlag`, `Bedtime and wake spread`, `Sleep debt` show values with an info button; under minimum they say e.g. `Needs 3 more free nights`; with no free or no work days: `Needs both work days and free days. Set them in Settings.`
- [x] **Step 2:** `NT tests/core/queries.test.js tests/public` → FAIL.
- [x] **Step 3: Implement.** Labels and limits as in spec §2; references added to `info-content.js` from the spec's [A] (n 23), [B] (n 24), [C] (n 25), noting "abstract only" for [B], [C] and "review" for [A].
- [x] **Step 4:** `NT` and `npm run test:e2e` → PASS (demo must leave none of the three empty).
- [x] **Step 5:** `git commit -m "feat: show sleep timing on the Sleep tab"`

### Task 8: Vitals watch calculation

**Files:** Create `src/core/vitals.js`, `tests/core/vitals.test.js`. Modify `src/core/compare.js`, `src/core/insights.js`, `tests/core/compare.test.js`, `tests/core/insights.test.js`.

**Interfaces:**
- Produces: `vitalsWatch(records, end) -> { date, level:'alert'|'warning'|'normal'|null, baselineBpm, baselineNights, nights:[{date, restingHr}], context:{respiratoryRate:{value,z,count}, hrv:{value,z,count}} } | null`. `records` are daily metrics; `end` is the view's end date. `getCachedInsights(...)` adds `vitals`.

**Security flag:** `none`
**Does NOT cover:** skin temperature, SpO₂; raw overnight heart rate.

Rules: `D` is the newest date ≤ `end` with `restingHr`; null if none or `D < addDays(end,-1)`. Tested days are `D-1` and `D`; baseline is the median `restingHr` of `[D-91, D-2]`, at least 7. `alert` if both are ≥ baseline+4, else `warning` if both ≥ +3, else `normal`; `level` null if `D-1` is missing or the baseline is too short. Context: `z` against mean and sample SD of `[D-30, D-1]`, at least 14, one decimal, null if SD is 0.

- [x] **Step 1: Failing tests**: baseline 60 with last two `64,64` → alert; `63,66` → warning; `66,62` → normal; 6 baseline days → level null, `baselineNights 6`; missing `D-1` → null level; newest resting HR 3 days before `end` → null result; a high HRV z alone changes no level; records after `end` ignored. `compare` no longer returns a resting-HR headline (the sleep one stays).
- [x] **Step 2:** `NT tests/core` → FAIL.
- [x] **Step 3: Implement**; remove `HR_HIGH_BPM`/`HR_MIN_DAYS` rule and update the header comment.
- [x] **Step 4:** → PASS. **Step 5:** `git commit -m "feat: compute the vitals watch"`

### Task 9: Vitals watch on Recovery and Home

**Files:** Modify `public/tabs/recovery.js`, `public/tabs/home.js`, `public/info-content.js`, `public/styles.css`, `src/demo/seed.js`. Test `tests/public/tabs.test.js`, `tests/public/info-content.test.js`.

**Interfaces:** Consumes `insights.vitals`. Produces Info key `vitalsWatch`.

**Security flag:** `none`

- [x] **Step 1: Failing tests**: Recovery card `Vitals watch` for each level; `alert` and `warning` show `Your body looks different from usual.` plus `Stress, alcohol, travel and hard exercise can cause this.` and an `Alert`/`Warning` word (not colour alone); `normal` says `No warning: resting heart rate was not 3 bpm or more above your usual on both days.`; null level says how many more nights it needs, or that last night is missing. Home shows the notice only for warning/alert, linking `#recovery`. No text matches /ill|sick|infection/i outside the Info entry.
- [x] **Step 2:** `NT tests/public` → FAIL.
- [x] **Step 3: Implement.** Info entry: label `adapted from research`, rules from Task 8, limits including `In a related system only 4-10% of alerts were confirmed respiratory infections.`; references spec [D] n 26, [E] n 27, [F] n 28.
- [x] **Step 4:** `NT` and `npm run test:e2e` → PASS. **Step 5:** `git commit -m "feat: show the vitals watch"`

### Task 10: Long-term and weekday calculations

**Files:** Create `src/core/long-term.js`, `tests/core/long-term.test.js`. Modify `src/core/queries.js`, `src/server/server.js`, `public/api.js`. Test also `tests/server/views.test.js`, `tests/public/api.test.js`.

**Interfaces:**
- Consumes: Task 5; `nightsOf` in `queries.js`.
- Produces:
  - `periodTrends(rows, {end, today}) -> { weeks:[{start, values, counts}] (26), months:[{month:'YYYY-MM', values, counts}] (12), monthChange: { [metric]: {current, previous, difference} } }`
  - `weekdayStats(rows, {end, today}) -> [{weekday, values, counts}]` in order Monday … Sunday, over `[end-83, end]`
  - rows: `{date, steps, asleepMin, restingHr, hrv, azm, load, weight, bedtime, wake, efficiency, sleepScore, recovery}`
  - `queries.longTermView(store, {date, timeZone, now}) -> {end, workDays, weeks, months, monthChange, weekdays}`; `GET /api/long-term?date=`; `api.getLongTerm({date})`

**Security flag:** `none`
**Does NOT cover:** the header range; personal bests; advice.

Rules: trend metrics are `steps, asleepMin, restingHr, hrv, azm, load, weight`; weekday metrics are all row fields but `weight`. A week needs 3 values, a month 5, a weekday 4, else null with the count. When `date === today`, `steps, azm, load` are ignored. `bedtime`/`wake` are clock minutes from the main sleep and use `circularMean`. `monthChange` compares the month of `end` with the one before. `asleepMin` comes from `nightsOf`, so nap-only dates have none.

- [ ] **Step 1: Failing tests** for each rule above (2 values → null, count 2; 3 → mean; bedtimes `1410, 1410, 30, 30` → 0; a Saturday-ending night lands on weekday 6; today's steps excluded but today's restingHr kept; a past `date` reads nothing later; empty store → 200 with `end: null` and empty lists; bad `date` → 400).
- [ ] **Step 2:** `NT tests/core/long-term.test.js tests/server tests/public/api.test.js` → FAIL.
- [ ] **Step 3: Implement.** Weeks are ISO weeks (Monday start). `sleepScore` is `scores.sleep`, `weight` the day's last weighing.
- [ ] **Step 4:** → PASS. **Step 5:** `git commit -m "feat: compute long-term and weekday averages"`

### Task 11: Trends tab

**Files:** Create `public/tabs/trends.js`. Modify `public/charts.js` (`TABS`: `{id:'trends', label:'Trends'}` before `info`), `public/index.html` (script tag), `src/server/config.js`, `public/info-content.js`, `public/styles.css`, `e2e/smoke.spec.js`. Test `tests/public/tabs.test.js`, `tests/server/server.test.js`.

**Interfaces:** Consumes `api.getLongTerm`. Produces Info keys `longTerm`, `weekdays`.

**Security flag:** `none`

- [ ] **Step 1: Failing tests**: `/tabs/trends.js` is served; the tab has a measure select and three cards, `Weekly averages`, `Monthly averages` (with this month against last), `By day of the week`; weekday values for `bedtime`/`wake` print as clock times and sleep as durations; work days are marked with the text `work day`; the weekday card says `Nights count on the day you wake up.`; a weekday under 4 shows `2 of 4`; no data → one big empty state.
- [ ] **Step 2:** `NT tests/public tests/server/server.test.js` → FAIL.
- [ ] **Step 3: Implement.** `barChart` for weeks and months; weekday card as a `UI.table` of all metrics (rows weekdays), plus a `barChart` for the selected measure except bedtime and wake. Gaps are null, never zero. Info: label `app estimate`; references spec [G] n 29, [H] n 30. `e2e` `EXPECTED.trends: { figures: 3, drawn: [] }`.
- [ ] **Step 4:** `NT` and `npm run test:e2e` → PASS; browser check in both themes and at phone width.
- [ ] **Step 5:** `git commit -m "feat: add the Trends tab"`

### Task 12: Documentation and final check

**Files:** Modify `README.md`, `docs/how-it-works.md`, `docs/google-health-api.md`, `session-log.md`, `state.md`.

**Interfaces:** nothing. **Security flag:** `none`

- [ ] **Step 1:** README "What you get": add to Sleep `breathing rate by stage, social jetlag, bedtime spread, sleep debt`; Recovery `vitals watch, overnight HRV`; Training `Google's heart rate zones`; new row `Trends | Weekly and monthly averages and averages by day of the week`; Settings mention work days.
- [ ] **Step 2:** `how-it-works.md`: add the rules of spec §2-4 under Scores; replace Comparison rule 2 with "Home also shows the vitals watch notice"; add `hrv-samples` to Export. `google-health-api.md`: add the four types to the "not part of the verified list" paragraph.
- [ ] **Step 3:** `NT`, `npm run lint`, `npm run test:e2e`, `docker build .` → all pass (`NT` includes the README restore test).
- [ ] **Step 4:** `git commit -m "docs: describe the new analytics"`

After merge the user runs `docker compose exec health node scripts/probe.js` to check real responses. No release is part of this plan.
