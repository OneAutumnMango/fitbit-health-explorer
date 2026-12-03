# Design: self-hosted web dashboard with fitbit-grafana features

Date: 2026-12-03. Status: approved.
Reference: https://github.com/arpanghosh8453/fitbit-grafana (features only; no Grafana or InfluxDB).

## 1. Goal

Keep the current look and scores, run the app as a small web server in Docker,
collect data hourly into a local database, and add the chosen features.

### In scope
- Intraday: heart rate timeline + histogram, steps timeline + hour-by-day heatmap,
  overnight SpO₂, band wear time.
- Sleep and body: long-term stage charts, efficiency trend, stage averages,
  sleep regularity grid, skin temperature, weight and BMI.
- Activity: distance, total calories, HR zones, sedentary/active time, richer workout table.
- Heart rhythm: ECG recordings and irregular rhythm notifications.
- Data: full history backfill, hourly sync, "Refresh now" button, tracker battery
  and last sync, CSV/JSON export.

### Non-goals
- GPS maps (not chosen).
- Any login or authentication (user decision; see §8).
- Electron desktop app (removed).
- Multiple users, Grafana, InfluxDB.
- Importing the old Electron `store.json` (backfill re-fetches the history).
  Journal entries and health records in it are not carried over.

## 2. Architecture

One Node process in one container.

```
browser ── HTTP ──> server.js ──> queries.js ──> db.js (SQLite, /data)
                        │
                        └──> scheduler.js ──> sync.js ──> health-client.js ──> Google Health API
```

| Unit | Does | Depends on |
|---|---|---|
| `server.js` | Static files from `public/`, JSON API | queries, scheduler, auth |
| `auth.js` | OAuth connect, token refresh (split from `health-client.js`) | google-auth-library |
| `health-client.js` | API calls, pagination, retry, response parsing | auth |
| `sync.js` | Decides what to fetch, writes it, recomputes scores | health-client, db |
| `scheduler.js` | Hourly run, manual run, single-run lock, backfill queue | sync |
| `db.js` | Schema and reads/writes; replaces `data-store.js` | `node:sqlite` |
| `queries.js` | Builds view payloads (from `insights.js`) | db, scoring |
| `public/` | `index.html`, `styles.css`, `renderer.js`, per-section chart modules | JSON API |

`baselines.js` stays; `scoring.js` is rewritten as described in §7a. `main.js` and `preload.js` are deleted.

### Choices

- **HTTP:** built-in `node:http`. No framework for about a dozen routes.
- **Storage:** SQLite through built-in `node:sqlite`, which needs Node 22.13 or newer
  (use Node 24 in Docker). The dev machine has Node 18, so it needs upgrading or tests
  must run in the container. The current single JSON file is rewritten on every write
  and cannot hold intraday history.
  Alternatives: `better-sqlite3` (native dependency), one JSON file per day (no
  dependency, but heatmaps and export get slow and awkward).
- **Charts:** hand-drawn SVG like the current ones. No chart library.

## 3. Data

### Tables
- `daily(date PK, json)`: the current per-day record plus new daily fields.
- `scores(date PK, json)`
- `intraday_hr(minute PK, avg, min, max, n)`
- `intraday_steps(minute PK, steps)`
- `intraday_spo2(ts PK, value)`
- `sleep_sessions(start PK, end, date, is_main, json)` (keeps naps separate from the main sleep)
- `workouts(id PK, start, json)`
- `body(ts PK, weight_kg, height_cm)`
- `ecg(id PK, start, json)` including the waveform; `irn(id PK, start, json)`
- `settings(key PK, json)`: profile, device, battery, sync and backfill progress.

All writes are upserts, so fetching a period twice never duplicates data.
Heart rate is stored as 1-minute avg/min/max, not raw samples.

### Google Health data types to add

| Feature | Data type / endpoint | Method |
|---|---|---|
| HR timeline, wear time | `heart-rate` | list, filter `heart_rate.sample_time.physical_time` |
| Steps timeline | `steps` | list, filter `steps.interval.start_time` |
| SpO₂ samples | `oxygen-saturation` | list, filter on `sample_time.physical_time` |
| Skin temperature | `daily-sleep-temperature-derivations` | list |
| Weight, BMI | `weight`, `height` | list |
| ECG | `electrocardiogram` (scope `googlehealth.ecg.readonly`) | list |
| Irregular rhythm | `irregular-rhythm-notification` (scope `googlehealth.irn.readonly`) | list |
| Distance, calories, sedentary | `distance`, `total-calories`, `sedentary-period` | dailyRollUp |
| Battery, last sync | `GET /v4/users/me/pairedDevices` | list |
| Time zone | `GET /v4/users/me/settings` | get |

These names come from the reference project's script and have **not been tested against
this account**. Phase 1 starts with a probe script that calls each one and records the
response shape as test fixtures. A type that is unavailable hides its card; it does not
block the rest. Active-minute levels are probed too; if none is available, the active
side of "sedentary vs active" uses Active Zone Minutes.

HR zone bars use the zone values already stored. Wear time is derived: a gap of more
than 5 minutes without a heart rate sample counts as "off". Sleep regularity and
long-term sleep charts are computed from stored sessions.

Lists must follow `nextPageToken`. The current client reads one page only, and uses
`pageSize: days` for sleep, which can drop nights when there are naps.

### Dates and time zones
Timestamps are stored in UTC. Days are grouped in the user's time zone (from Google
settings, overridable with `TZ`). Today the code takes dates from UTC strings
(`todayISO`, `s.end.slice(0,10)`), which would be wrong in a UTC container.

## 4. Sync

- **Hourly** (and once at startup):
  - Intraday: from the newest stored sample minus 2 hours to now. If the tracker was
    offline for days, this covers the gap.
  - Daily values, sleep, workouts: today and the previous 2 days, plus any missing days.
  - Battery and last sync: one call.
- **Once a day:** re-fetch the last 3 days of intraday data to catch late arrivals.
- **Refresh now:** runs the same job immediately. If a run is already going, it joins it.
- Opening or reloading the page reads only the database. It never calls Google.
- **Backfill:** runs automatically after first connect, newest day first, back to the
  membership start date (`BACKFILL_START` overrides). Progress is saved per day and per
  data type, so a restart resumes. Hourly sync takes priority over backfill. The UI
  shows progress.
- Finished past days are not fetched again outside these rules.

## 5. HTTP API

| Route | Purpose |
|---|---|
| `GET /api/status` | Connected, last sync, running, backfill progress, errors, battery |
| `GET /api/insights?days=` | Current dashboard payload and scores |
| `GET /api/trends?days=` | Trend series |
| `GET /api/day?date=` | HR, steps, SpO₂, wear segments for one day |
| `GET /api/sleep?days=` | Stages, efficiency, regularity |
| `GET /api/heatmap?days=` | Steps per hour per day |
| `GET /api/settings`, `PUT /api/settings` | Score inputs |
| `GET /api/body?days=`, `GET /api/workouts?limit=&offset=` | Body trends, workout table |
| `GET /api/export?dataset=&format=csv\|json&from=&to=` | Download |
| `POST /api/sync` | Refresh now |
| `GET /api/auth/start`, `GET <path of OAUTH_REDIRECT_URI>`, `POST /api/auth/complete`, `POST /api/auth/disconnect` | Google connection |

The browser replaces `window.healthAPI` (Electron IPC) with a small `fetch` wrapper of
the same method names, so most of `renderer.js` is unchanged.

## 6. UI

Same liquid-glass style and light/dark toggle; the custom title bar becomes a normal
header with tabs across the top.

| Tab | Contents |
|---|---|
| **Home** | General stuff only: Recovery, Sleep, Load and HRV status for today, fitness age, last night's sleep, steps and resting HR, latest workout, a trend chart, battery and last sync. Cards link to their tab. |
| **Sleep** | Timeline, long-term stages, efficiency, regularity, overnight SpO₂, skin temperature |
| **Heart rhythm** | ECG list with the device's result, average HR and waveform; irregular rhythm notifications |
| **Recovery** | HRV status and 7-day trend, resting HR, respiratory rate, SpO₂, Recovery breakdown |
| **Training** | Daily load, 7- and 28-day load trends, HR zones, workout table, fitness age and VO₂ estimate |
| **Activity** | Steps, step heatmap, distance, calories, active vs sedentary |
| **Day** | Date picker: HR timeline and histogram, steps timeline, wear time |
| **Body** | Weight, BMI |
| **Info** | How every stat is calculated, its limits, and the papers behind it (below) |

### Info page

One entry per stat: HRV status, Recovery, Sleep score, Sleep Regularity Index, Load and
load trends, Fitness age and VO₂ estimate, wear time, and the resting HR and steps
context. Each entry has:

- what it means, in plain words;
- the formula and the inputs it uses, including your current settings;
- a label: **published measure**, **adapted from research** or **app estimate**;
- limits and known error;
- numbered references to the §7a sources, with full citation and link.

A reference list closes the page. References that support only part of an entry say
which part, and secondary sources are marked as such. The ⓘ button on each score opens
a short summary with a link to its entry. Content and references live in one data file
(`public/info-content.js`) used by both, so they cannot drift apart. The page works
offline; only following a link leaves the app. A test checks that every score has an
entry and every reference number resolves.

Before release, each cited paper is opened and checked against the claim it supports,
and full author, title, journal and year are filled in.

Header: "Refresh now", "Updated N min ago", Export, Settings, Connect/Disconnect.
Time ranges add "1 year" and "All" for long-term charts. Settings holds the inputs the
scores need (§7a): sex, waist, activity answers, max HR override, sleep need.

## 7a. Scores

No consumer "recovery", "readiness" or "strain" composite has an accepted reference
standard, and a 2025 review of 14 such scores from 10 makers found validity unclear
[1]. So the app shows **published measures** where they exist, and labels every weight
or scaling constant it chose itself as "app estimate" in the ⓘ panel, with sources.

### HRV status (replaces the Readiness number)
- 7-day rolling mean of ln(HRV), at least 4 readings, against the personal baseline
  (previous 60 days) [2][3].
- Normal range = baseline mean ± 0.5 SD. This width is a convention; published
  definitions differ [3].
- Output: below / within / above normal. Within: train as planned. Below: go easier.
  This is the decision rule tested in HRV-guided training [4]. "Above" is shown without
  advice.

### Recovery (0–100, app estimate)
Keeps today's method (weighted z-scores against a 30-day baseline) with ln(HRV)
instead of raw HRV. Weights stay HRV 0.5, resting HR 0.25, sleep 0.15, respiratory
rate 0.1; these and the colour bands are not research-derived.

Evidence for the entry on the Info page: no peer-reviewed validation of a composite
recovery score against next-day outcomes was found in a limited search. Overnight resting
HR from wearables was acceptably accurate and HRV varied by device
([Dial et al. 2025](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12367097/)). Resting HRV
rose with positive adaptation but was largely unaffected by overreaching
([Bellenger et al. 2016](https://link.springer.com/article/10.1007/s40279-016-0484-2)).
Saw et al. 2016 (self-reported wellness) is not yet checked and has no link here.
Decision: keep the number, labelled "app estimate", beside HRV status.

### Sleep (0–100, app estimate from published targets)
- Duration against sleep need (default 8 h; adults should get at least 7 h [5]): 0.5
- Efficiency, full marks at 85% or more [6]: 0.25
- Regularity (below): 0.25
- The deep+REM and disturbance parts are removed: the expert panel did not agree that
  sleep stages indicate quality [6], and wrist devices stage sleep only moderately
  well [7].

### Sleep Regularity Index
`SRI = 200 × (minutes in the same asleep/awake state 24 h apart) / (minutes compared) − 100` [8]
over the last 7 days. Days without tracker data are excluded, not counted as awake.
Higher SRI was associated with lower mortality, more strongly than sleep duration [9].

### Load (replaces Strain)
- Banister TRIMP per minute: `x = (HR − HRrest) / (HRmax − HRrest)`;
  men `0.64·e^(1.92x)`, women `0.86·e^(1.67x)`, times x, summed [10].
- HRmax = `208 − 0.7 × age` (error about 10 bpm) [11], with a manual override.
- App choices: only minutes with x ≥ 0.3 count, so resting hours add nothing; the 0–21
  gauge is `21 × (1 − e^(−TRIMP/τ))` with τ tunable. Raw TRIMP is shown too.
- TRIMP was designed for exercise sessions, so an all-day total is an adaptation.
- Trends: 7-day and 28-day exponentially weighted averages as two lines. No
  acute:chronic ratio or injury-risk number, because that ratio has known statistical
  problems [12].
- Days without intraday HR show no load.

### Fitness age (replaces Physio Age and "pace of aging")
- Estimated VO₂peak [13]:
  men `100.27 − 0.296·age + 0.226·PA − 0.369·waist_cm − 0.155·RHR`;
  women `74.736 − 0.247·age + 0.198·PA − 0.259·waist_cm − 0.114·RHR`.
- Fitness age = the age whose average VO₂max matches the estimate, interpolated between
  decade midpoints of these averages [14] and limited to 20–75:

  | Age | 20s | 30s | 40s | 50s | 60s | 70+ |
  |---|---|---|---|---|---|---|
  | Men | 54 | 49 | 47 | 42 | 39 | 34 |
  | Women | 43 | 40 | 38 | 34 | 31 | 27 |

- **It is rough.** The error is about 5–6 mL/kg/min, which on this table is well over
  10 years of fitness age. It comes from a Norwegian population. The UI shows it as an
  estimate with a range; the trend means more than the number.
- Needs sex, waist and the HUNT physical activity index (0–45). Without them the card
  asks for them.
- **To verify before building:** the index's scoring rule, and the equations against
  the original paper (we read them reproduced in a second paper).

### Context shown, not turned into scores
- Resting HR: each +10 bpm was associated with 9% higher all-cause mortality risk
  across populations [15].
- Steps: more steps, lower mortality, levelling off around 6,000–8,000 for older and
  8,000–10,000 for younger adults [16].

### Input caveats
Check in the probe that Fitbit's HRV value is RMSSD. Missing inputs give no score
rather than a default. All scores are recomputed from stored data, so old values will
change. These are wellness estimates, not medical advice.

### Sources
1. [Doherty et al. 2025, composite health scores in wearables](https://www.degruyterbrill.com/document/doi/10.1515/teb-2025-0001/html?lang=en)
2. [Australian Institute of Sport, HRV best practice guide](https://www.ais.gov.au/__data/assets/pdf_file/0013/1130260/HRV-BPG_FINAL.pdf)
3. [Plews et al., HR measure methodology](https://www.researchgate.net/publication/235906316_Evaluating_Training_Adaptation_With_Heart-Rate_Measures_A_Methodological_Comparison)
4. [Vesterinen et al. 2016, HRV-guided training](https://pubmed.ncbi.nlm.nih.gov/26909534/)
5. [AASM/SRS sleep duration consensus](https://pmc.ncbi.nlm.nih.gov/articles/PMC8494094/)
6. [Ohayon et al. 2017, NSF sleep quality](https://pubmed.ncbi.nlm.nih.gov/28346153/)
7. [Six wrist devices vs polysomnography, 2025](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12038347/)
8. [SRI definition, Frontiers 2021](https://www.frontiersin.org/journals/neuroscience/articles/10.3389/fnins.2021.700923/full)
9. [Windred et al., sleep regularity and mortality](https://pmc.ncbi.nlm.nih.gov/articles/PMC10782501)
10. [Open-access use of Banister TRIMP](https://pdfs.semanticscholar.org/4e71/b9fcb4fb3170450e6e0ef9b79da67493906c.pdf); the women's constants rest on secondary sources
11. [Tanaka et al. 2001](https://pubmed.ncbi.nlm.nih.gov/11153730/)
12. [Review of workload ratio problems](https://pmc.ncbi.nlm.nih.gov/articles/PMC9012875)
13. [Nes et al. 2011 equations as reproduced by Peterman et al. 2020](https://pmc.ncbi.nlm.nih.gov/articles/PMC7428991/)
14. [NTNU CERG, HUNT3 measured fitness averages](https://www.ntnu.edu/cerg/fitness-numbers)
15. [Zhang et al. 2016, CMAJ](https://pmc.ncbi.nlm.nih.gov/articles/PMC4754196/)
16. [Paluch et al. 2022, steps](https://www.thelancet.com/pdfs/journals/lanpub/PIIS2468-2667(21)00302-9.pdf) and the related harmonised cardiovascular analysis

Most sources were checked from search excerpts; [13]–[15] were read on the page.

## 7. Connecting Google, deployment

- The redirect URL is set by the Docker env var `OAUTH_REDIRECT_URI`, for example
  `https://example.com/callback`. Default: `http://localhost:8080/oauth/callback`.
  The server handles the callback on whatever path that URL has, and refuses to start
  if the value is not a valid http(s) URL or its path collides with an `/api/` route.
- OAuth client type depends on the value:
  - a custom domain needs a **Web application** client, with that exact URL added under
    "Authorized redirect URIs" and its JSON saved as `credentials.json`;
  - a `localhost` value also works with the existing Desktop client.
- With a custom domain, the proxy or tunnel must forward that path to the container.
  The return trip happens in your browser, so Cloudflare Access can stay in front.
- If the redirect cannot reach the app (localhost default, browsing from another
  machine), paste the address bar URL into the connect dialog. A `state` value is
  checked either way.
- New scopes `googlehealth.settings.readonly` (battery, time zone),
  `googlehealth.ecg.readonly` and `googlehealth.irn.readonly` must be added on the
  Data Access page, and you must reconnect once. If one is not granted, only its cards
  are hidden.

Heart rhythm data is shown as the device reported it (for example sinus rhythm, atrial
fibrillation, inconclusive). The app does not analyse the waveform or add its own
interpretation, and says it is not a diagnosis. Home shows a notice for a new irregular
rhythm notification or an atrial fibrillation result. Both are included in export and on
the Info page. Type names are from Google's [data types page](https://developers.google.com/health/data-types/vitals)
and are probed in phase 1; storage is phase 2, views are phase 4.
- In "Testing" publishing status Google expires the refresh token after 7 days, which
  would stop an unattended server. Set the app to "Production". The UI shows a
  reconnect banner whenever the token is rejected.
- `Dockerfile` (Node 24 slim) and `compose.yml`: volume `/data` holds the database,
  `token.json` and `credentials.json`; port `127.0.0.1:8080:8080`; `TZ`;
  `OAUTH_REDIRECT_URI`;
  `restart: unless-stopped`. To expose on the LAN, change the port line to `8080:8080`.
- The README is rewritten for server use, including a new screenshot.

## 8. Security

There is no authentication, as requested. **Anyone who can reach the port can read and
export all your health data, and disconnect the account.** The default binding is this
machine only. If you use Cloudflare, put Cloudflare Access in front; a plain tunnel is
public.

One cheap guard that adds no login: state-changing routes require
`Content-Type: application/json` and no CORS headers are sent, so another website open
in your browser cannot trigger them. Static serving is limited to `public/`, and tokens
and credentials are never returned by any route. The current "raw API response" panel
is removed.

## 9. Errors

| Case | Behaviour |
|---|---|
| 429 | Wait for `Retry-After` (else exponential backoff); backfill pauses and resumes |
| 5xx / network | Up to 3 retries, then skip; the period stays marked incomplete |
| Token rejected | Stop syncing, show reconnect banner; stored data still viewable |
| One data type fails | Others continue; that card shows the error |
| Missing `credentials.json` | Server starts and shows setup instructions |
| Restart during sync | Upserts and saved progress make the rerun safe |

## 10. Testing

`node --test`, no live network. Parsers use fixtures recorded by the probe (with
personal values replaced). Covered: pagination, sync window selection, backfill resume,
retry, time zone and DST day boundaries, wear gaps, regularity grid, CSV escaping,
API routes, and each formula in §7a against hand-worked values. Score recomputation
is limited to affected days and their baseline window, and timed with 3 years of data.
Each phase ends with a manual check in the container against the real account.

Current state: 25 tests pass and 2 test files fail because dependencies are not
installed (`google-auth-library` missing).

## 11. Phases

Each phase leaves a working app and gets its own implementation plan.

1. **Server foundation:** probe, SQLite, web server, OAuth, hourly sync, Refresh now,
   Docker, current dashboard in the browser, Electron removed.
2. **New data:** pagination, intraday and new daily types, backfill, retry, battery.
3. **Scores:** the §7a calculations, settings inputs, and their tests.
4. **New views:** tabs, home page, charts, workout table, export, Info page, README.

Until phase 3, phase 1 and 2 show the current scores unchanged.

## 12. Risks

- A data type may not exist or may need another scope or device. The probe in phase 1
  finds this early.
- Google's rate limits are not confirmed here. A multi-year backfill of intraday data
  could take a day or more (the reference reports over a day for about 2 years on the
  old Fitbit API).
- Scores will differ from today's because both the formulas and the history change.
