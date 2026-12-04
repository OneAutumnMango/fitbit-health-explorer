# Fitbit Health Explorer

> **Open-source WHOOP / Bevel alternative** — a free, local-first health dashboard for your **Fitbit** data.

A self-hosted web dashboard, run with Docker, that connects to the **Google Health API** (the successor to
the deprecated Fitbit Web API) and renders a **WHOOP / Bevel‑style dashboard** from your
Fitbit wearable data: **derived scores** (HRV status, Recovery, Sleep, Load, Fitness age)
plus sleep, heart rhythm records, recovery vitals, training, activity, single days and
body measurements — all computed locally with no subscription fees.

Developed against a **Fitbit Charge 6**. Other devices that sync to the Google Health API,
such as Pixel Watch, Fitbit Sense 2 or Versa 4, should work but have not been tested.
A card says so when your device or account has no data for it.

![The Home tab, filled with made-up data](docs/images/preview.png)

*The Home tab with synthetic data.*

### Why?

- 🆓 **Free** — no monthly subscription like WHOOP ($30/mo) or Bevel
- 🔒 **Private** — data is stored on your own machine; the only outside service is Google
- 📊 **Detailed** — sleep timeline graph with hover crosshair, stage breakdown, trend charts
- ⚡ **Fast** — pages load from a local database that syncs hourly
- 🎨 **Beautiful** — liquid-glass UI with light/dark mode

### Keywords & Comparisons

Fitbit dashboard, WHOOP alternative, Bevel alternative, free WHOOP, open source health dashboard,
Fitbit recovery score, Fitbit sleep score, Fitbit training load, fitness age,
HRV tracking, sleep stages, Google Health API, Fitbit Charge 6 dashboard, Pixel Watch dashboard,
health metrics, wearable analytics, quantified self, biometrics dashboard.

---

Raw metrics are synced to a local store and turned into scores.

## Tabs

| Tab | Contents |
|-----|----------|
| **Home** | Today's scores, last night's sleep, steps, resting heart rate, latest workout, one trend chart, your profile, and a notice for a recent atrial fibrillation result or irregular rhythm notification |
| **Sleep** | Timeline of the latest night, stages over time, efficiency, averages, regularity grid, overnight SpO₂, skin temperature, naps |
| **Heart rhythm** | ECG recordings with the device's result, average heart rate and waveform in mV; irregular rhythm notifications. Not a diagnosis |
| **Recovery** | HRV status with its normal range, Recovery breakdown and history, resting heart rate, respiratory rate, SpO₂ |
| **Training** | Daily load, 7- and 28-day load averages, heart rate zones, workouts, fitness age and VO₂peak estimate |
| **Activity** | Steps, steps by hour (at most 366 days), distance, total calories, active and sedentary time |
| **Day** | One day: heart rate timeline and distribution, steps per hour, wear time |
| **Body** | Weight and BMI |
| **Info** | How every score is calculated, your settings and latest inputs, limits and references |

The header has the time range (7 to 365 days, or all), **Refresh now**, **Export**,
**Settings**, the light / dark toggle and the Google connection. It also shows the
tracker's battery and last phone sync, and how far the history fetch has got.
A range ends on the newest day that has stored data.

## Export

**Export** downloads stored data as CSV or JSON, optionally between two dates:
daily metrics, scores, sleep sessions, workouts, heart rate by minute, steps by
minute, SpO₂ readings, weight and height, ECG recordings (with waveforms) and
irregular rhythm notifications. The same files come from
`/api/export?dataset=&format=csv|json&from=&to=`, with `dataset` one of `daily`,
`scores`, `sleep`, `workouts`, `heart-rate`, `steps`, `spo2`, `body`, `ecg`, `irn`.
In CSV, text that starts like a spreadsheet formula gets a leading `'`. ECG CSV has
one row per waveform sample (`sample`, `value`), with the recording's details
repeated; a 30-second recording is about 7,500 rows, so use the dates to stay within
a spreadsheet's row limit. JSON keeps one record per ECG. The page fetches the whole
file before saving it, so a failed export is shown and nothing is saved. Closing the
dialog while it prepares cancels the export.

## Data and backups

All data is in one SQLite database, `data/health.db`. Once a night the app copies
it to `data/backups/health-YYYYMMDDTHHMMSSZ.db.gz` (time in UTC; a second backup in
the same second adds `_001`). The copy is taken while the app runs, checked for
integrity, compressed, and only then given its name, without replacing any file.
New files are readable by their owner only.

**In a backup:** everything in the database — synced data, scores and your settings.
**Not in a backup:** `token.json` (your Google sign-in), `credentials.json` and
`.env`. After restoring onto a new machine, set up the client and connect again.
A backup is not encrypted and holds your health data.

- **When:** at `BACKUP_TIME` in the app's time zone (`TZ`, else the one from your
  Google account, else UTC), and at startup if the newest backup is more than 24
  hours old. Nothing is backed up while there is no data. A failed backup is tried
  again after a minute, then less often, up to hourly, and the page shows the error.
- **Retention:** the newest `BACKUP_KEEP` backups, plus the newest one of each of
  the `BACKUP_KEEP_WEEKLY` ISO weeks (UTC) before the newest backup's week that
  have no backup among those. Files dated more than 5 minutes in the future are
  neither counted nor deleted. Only files with the exact name above are ever
  deleted.
- **A much smaller backup** (under half the size of an earlier one) may mean lost
  data, so nothing is deleted and the page warns until you remove the larger old
  files, or the data has grown back.
- **One folder per instance:** do not share `BACKUP_DIR` between two copies of the
  app. Each deletes old backups and leftover temp folders there as its own.
- **By hand:** **Export** in the header has **Back up now** (at most once a minute)
  and **Download latest**. The API is `POST /api/backup` (JSON content type),
  `GET /api/backup` and `GET /api/backup/download` (`?file=` for a listed name).
  `BACKUP_ENABLED=false` turns off only the nightly backups.

**Copies on the same disk do not survive its loss. Copying backups to another
machine or drive is up to you.**

### Restore

Run these in the folder with `docker-compose.yml`, with your backup's name in place of the
example. The file steps run inside a container, as the user the app runs as, so the
restored database belongs to that user; do not unpack it with `sudo`, which leaves a
root-owned `health.db` the app cannot write. The `chown` step gives `data/` back to
that user (for example a backup you copied there): use your own numbers instead of
`1000:1000` if you start the app with another `UID` / `GID`, and set the same for
these `docker compose` commands. The current database is moved aside, not deleted.
Its `-wal`, `-shm` and `-journal` files must not stay beside the restored one:
SQLite would apply them to it and could corrupt it.

**Run the steps one at a time and stop if one fails**; do not start the app after a
failed restore. If you are restoring because data was lost, also copy the good backup
somewhere else, so that retention cannot remove it later.

```bash
docker compose stop health
sudo chown -R 1000:1000 data
docker compose run --rm --no-deps -T health sh -ec '
  cd /data
  backup=backups/health-YYYYMMDDTHHMMSSZ.db.gz
  gzip -t "$backup"
  old=before-restore-$(date +%Y%m%d-%H%M%S)
  mkdir "$old"
  for f in health.db health.db-wal health.db-shm health.db-journal; do
    if [ -e "$f" ]; then mv "$f" "$old"/; fi
  done
  umask 077
  gunzip -c "$backup" > health.db
'
docker compose up -d health
```

On a new machine, first set up `.env` or `credentials.json` as under **Run**, put the
backup in `data/backups/`, and end with `docker compose up -d --build health`
instead. `docker compose stop` does nothing there.

The next sync fetches what is newer than the backup. Delete the
`data/before-restore-…` folder once you are satisfied. If your `BACKUP_DIR` is
elsewhere, copy the file into `data/backups/` first.

## Prerequisites

- Docker with Compose.
- A Google Cloud project with the **Google Health API** enabled. Follow the official
  [setup guide](https://developers.google.com/health/setup).

In that project:

1. Create an **OAuth 2.0 Client ID** and note its client ID and secret:
   - for the default `localhost` address, type **Desktop app**;
   - for your own domain, type **Web application**, with your exact redirect URL
     (for example `https://example.com/oauth/callback`) under
     "Authorized redirect URIs".
2. On the OAuth **Audience** page, add your account as a user, then publish the app
   to **Production**. In "Testing", Google expires the sign-in after **7 days**.
3. On the **Data Access** page, add these read-only scopes:
   - `googlehealth.profile.readonly`
   - `googlehealth.activity_and_fitness.readonly`
   - `googlehealth.sleep.readonly`
   - `googlehealth.health_metrics_and_measurements.readonly`
   - `googlehealth.settings.readonly`
   - `googlehealth.ecg.readonly`
   - `googlehealth.irn.readonly`

## Run

Make your own `.env` file from `.env.example` and fill in the client ID and secret.
Then:

```bash
mkdir -p data
docker compose up -d --build
```

Open <http://localhost:8080> and click **Connect with Google**. If the page Google
sends you back to does not load (for example, you are browsing from another
machine), copy its address into the connect dialog.

Instead of `.env`, you can save the client's downloaded JSON as
`data/credentials.json`. If both are present, `.env` wins. After editing `.env`,
run `docker compose up -d` again.

Create `data/` yourself before the first start; if Docker creates it, the app
cannot write to it. The container runs as user 1000. If yours differs, start with
`UID=$(id -u) GID=$(id -g) docker compose up -d --build`.

### Settings

| Environment variable | Default | Meaning |
|---|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | none | Your OAuth client |
| `OAUTH_REDIRECT_URI` | `http://localhost:8080/oauth/callback` | Where Google returns after sign-in |
| `TZ` | your Google account's time zone | Time zone used to group days |
| `BACKFILL_START` | your membership start date, else 90 days ago | Oldest date (`YYYY-MM-DD`) of history to fetch |
| `ALLOWED_HOSTS` | none | Extra host names or addresses the dashboard is reached by, comma separated |
| `SYNC_INTERVAL_MINUTES` | `60` | Time between syncs (5 to 1440) |
| `BACKFILL_STEP_DELAY_SECONDS` | `1` | Pause between history fetch steps (0 to 3600) |
| `BIND_ADDRESS`, `HOST_PORT` | `127.0.0.1`, `8080` | Compose: where the dashboard is published |
| `DATA_PATH` | `./data` | Compose: host folder for the data |
| `UID`, `GID` | `1000` | Compose: user the container runs as |
| `RESTART_POLICY` | `unless-stopped` | Compose: restart policy |
| `BACKUP_ENABLED` | `true` | `false` turns off nightly backups |
| `BACKUP_TIME` | `03:00` | Time of the nightly backup, `HH:MM` |
| `BACKUP_KEEP` | `3` | Newest backups to keep (at least 1) |
| `BACKUP_KEEP_WEEKLY` | `4` | Also keep the newest of this many earlier weeks; `0` for none |
| `BACKUP_DIR` | `backups` in the data folder | Where backups go. With Compose this is a path inside the container, so it needs its own volume if outside `/data` |

To reach the dashboard from your LAN, set `BIND_ADDRESS=0.0.0.0` in `.env`
and list the name or address you browse to in `ALLOWED_HOSTS`
(for example `ALLOWED_HOSTS=nas.local,192.168.1.5`).

The server answers only requests whose `Host` is `localhost`, `127.0.0.1`, `[::1]`
(any port), the host of `OAUTH_REDIRECT_URI` if you set it, or one in
`ALLOWED_HOSTS`. Others get 403, which stops other websites from reaching the app
through DNS rebinding.

## Security

**There is no login.** Anyone who can reach the port can read your health data and
disconnect the account. By default only this machine can reach it. If you expose it
through a Cloudflare Tunnel, put **Cloudflare Access** in front: a plain tunnel is
public.

Export and backups are covered by this too: anyone who reaches the port can download
everything.

`.env` holds your client secret. `data/` holds your health database, `token.json`
and any `credentials.json`. Both are git-ignored; never commit or share them.

## Appearance

A **liquid-glass** (glassmorphism) style with a light / dark toggle in the header.
The choice is saved in your browser.

## Sync

- The server syncs at startup and then hourly (`SYNC_INTERVAL_MINUTES`). **Refresh now** syncs immediately.
- Opening the page only reads the local database.
- The first sync fetches 90 days of daily data. Later ones fetch the last 3 days, or
  everything since the last complete sync if that is longer ago, up to 90 days. Days
  older than that, after a longer time offline, are fetched by the history fetch.
- Heart rate, steps and SpO₂ samples start from yesterday (two days back in the daily
  re-fetch); older samples come from the history fetch.
- If part of a sync fails, the rest is saved and the same period is fetched again.
- After a sync, older history is fetched in small steps, newest first, down to
  `BACKFILL_START`. Years of history can take hours. A restart resumes where it
  stopped, and an error pauses it until the next sync.
- A data type that Google refuses during the history fetch is asked for again on a
  later day, 30 days at a time over the whole refused range, and the header names it
  until then.
- Connecting a different Google account starts the history fetch over. Data already
  stored from the other account is not removed.
- A time zone change files stored sleep under its new dates and recalculates every
  score. Scores are also recalculated after an update that changes them, and after
  saving settings. This runs in batches; the page stays usable meanwhile.
- Irregular rhythm notifications are all fetched at every sync.

## Architecture

| Path | Role |
|------|------|
| `src/server/` | HTTP server and API, schedulers, backups, configuration |
| `src/google/` | OAuth and Google Health API calls |
| `src/sync/` | Chooses what to fetch and stores it |
| `src/store/` | SQLite database |
| `src/core/` | Scores and baselines, dates, read payloads for the tabs, export |
| `public/` | The page: `renderer.js` (shell), `charts.js` (SVG charts and helpers), `tabs/`, `info-content.js` (text of the Info tab), `api.js` |
| `scripts/probe.js` | Records Google response shapes, personal values replaced |
| `tests/` | Unit tests, in matching folders |

Tests need Node 22.16 or newer, so run them in Docker:

```bash
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/app -w /app node:24-slim sh -c "npm install && npm test"
```

## Scores

These are wellness estimates, not medical advice. A missing input gives no score.
Each is labelled *published measure*, *adapted from research* or *app estimate*; the
**Info** tab has the formulas, limits and numbered references.

- **HRV status** (adapted from research) — the 7-day mean of ln(HRV), at least 4
  readings, against the 60 days before those (at least 14): below, within or above the
  mean ± 0.5 SD.
- **Recovery, 1–99** (app estimate) — weighted z-scores against your previous 30 days:
  ln(HRV) 0.5, resting HR 0.25, minutes asleep 0.15, respiratory rate 0.1.
- **Sleep, 0–100** (app estimate) — duration against your need (0.5), efficiency with
  full marks from 85% (0.25) and sleep regularity (0.25).
- **Sleep Regularity Index** (published measure) — how alike asleep and awake times are
  24 hours apart over 7 days, with at least 5 days of data. A day has data if most of
  a night (not a nap) falls in its noon-to-noon window.
- **Load, 0–21** (adapted from research) — training impulse (TRIMP) from
  minute-by-minute heart rate. Needs your sex, a resting heart rate and a max heart
  rate (your setting, or from your age). Shown with 7- and 28-day weighted averages.
- **Fitness age** (adapted from research) — a rough estimate from age, sex, waist,
  activity answers and resting heart rate, with a range, as is the VO₂peak estimate.
- **Wear time** (app estimate) — a gap of more than 5 minutes without a heart rate
  sample counts as not worn.

Enter sex, waist, activity answers, max heart rate and sleep need in **Settings**.
Saving recalculates your history. The **ⓘ** buttons give a short summary with the
latest inputs and a link to the full entry on the Info tab.

## Google Health API notes (learned while building)

- **Base URL:** `https://health.googleapis.com`, paths under `/v4/users/me/...`.
- **Data type IDs are kebab‑case in URLs** (`heart-rate`, `oxygen-saturation`,
  `body-fat`), but **snake_case in `filter` params** (`heart_rate`). camelCase
  returns `400 Invalid data type ID`.
- **`dailyRollUp` ranges are capped** (heart‑rate fails beyond ~14 days), so long
  ranges are fetched in ≤14‑day chunks and merged.
- **Methods** on `/v4/users/me/dataTypes/{type}/dataPoints`:
  - `list` — `GET` (intraday / log data), supports `?filter=` and `?pageSize=`.
  - `rollUp` — `POST :rollUp`, body `{ range:{startTime,endTime}, windowSize:"86400s" }`.
  - `dailyRollUp` — `POST :dailyRollUp`, body `{ range:{start:{date},end:{date}}, windowSizeDays:1 }`.
  - Not every type supports every action; the API error lists allowed actions.
- **Singletons:** `GET /v4/users/me/profile`, `/identity`, `/settings`.

### Verified working data types (with a Fitbit Charge 6)

| Metric | Data type ID | Method used |
|--------|--------------|-------------|
| Resting heart rate | `daily-resting-heart-rate` | list |
| Heart rate variability | `daily-heart-rate-variability` | list |
| SpO₂ | `daily-oxygen-saturation` | list |
| Respiratory rate | `daily-respiratory-rate` | list |
| Steps | `steps` | dailyRollUp |
| Active energy | `active-energy-burned` | dailyRollUp |
| Heart rate (avg/min/max) | `heart-rate` | dailyRollUp |
| Active Zone Minutes | `active-zone-minutes` | dailyRollUp |
| Sleep (stages) | `sleep` | list |
| Workouts | `exercise` | list |

The app also requests these, which are not part of the verified list above:
`distance`, `total-calories`, `sedentary-period` and `active-minutes` (dailyRollUp);
`daily-sleep-temperature-derivations`, `weight`, `height`, `electrocardiogram` and
`irregular-rhythm-notification` (list); and the paired devices, for the tracker's
battery.

## Scope notes

- Supporting more than 100 users requires a Google third-party security review.
