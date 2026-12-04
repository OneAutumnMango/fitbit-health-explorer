# Fitbit Health Explorer

A self-hosted dashboard for your Fitbit data. It syncs from the Google Health API into a
local SQLite database and shows scores, sleep, heart rhythm records, training, activity
and body measurements in your browser. No subscription, and your data stays on your machine.

![The Home tab, filled with made-up data](docs/images/preview.png)

*The Home tab with synthetic data.*

Developed against a Fitbit Charge 6. Other devices that sync to the Google Health API,
such as Pixel Watch, Sense 2 or Versa 4, should work but have not been tested.

> **There is no login.** Anyone who can reach the port can read and download your health
> data. Read [Security](#security) before exposing it beyond your own machine.

## Contents

- [Quick start](#quick-start)
- [Configuration](#configuration)
- [What you get](#what-you-get)
- [Backups](#backups)
- [Security](#security)
- [Development](#development)

## Quick start

You need Docker with Compose 2.24 or newer, and a Google account with Fitbit data.

### 1. Create a Google OAuth client

In a Google Cloud project with the **Google Health API** enabled
([official setup guide](https://developers.google.com/health/setup)):

1. Create an **OAuth 2.0 Client ID** and note the client ID and secret.
   - For `localhost`, choose type **Desktop app**.
   - For your own domain, choose **Web application** and add your exact redirect URL
     (such as `https://example.com/oauth/callback`) under "Authorized redirect URIs".
2. On the **Audience** page, add your account as a user, then publish the app to
   **Production**. In "Testing", the sign-in expires after 7 days.
3. On the **Data Access** page, add these read-only scopes:

   ```text
   googlehealth.profile.readonly
   googlehealth.activity_and_fitness.readonly
   googlehealth.sleep.readonly
   googlehealth.health_metrics_and_measurements.readonly
   googlehealth.settings.readonly
   googlehealth.ecg.readonly
   googlehealth.irn.readonly
   ```

Google requires a security review for an app with more than 100 users.

### 2. Start the container

You only need two files, in a folder of their own. The image is pulled for you.

```bash
mkdir fitbit-health-explorer && cd fitbit-health-explorer
base=https://raw.githubusercontent.com/OneAutumnMango/fitbit-health-explorer/main
curl -fLO $base/docker-compose.yml
curl -fL -o .env $base/.env.example
```

Fill in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`, then:

```bash
mkdir data                # create it yourself, or the container cannot write to it
docker compose pull
docker compose up -d
```

The image is built for amd64 and arm64. The container runs as user 1000; if your user
differs (`id -u`), set `UID` and `GID` in `.env`.

### 3. Connect

Open <http://localhost:8080> and click **Connect with Google**. If the page Google sends
you back to does not load (for example, you are browsing from another machine), copy its
address into the connect dialog.

Then open **Settings** and enter your sex, waist measurement and activity answers. Fitness
age and Load need them. Check your work days too (Monday to Friday by default): social
jetlag uses them.

The first sync fetches 90 days of daily data. Older history follows in the background.

### Everyday commands

| Task | Command |
|---|---|
| See logs | `docker compose logs -f health` |
| Stop | `docker compose down` |
| Apply `.env` changes | `docker compose up -d` |
| Update | `docker compose pull && docker compose up -d` |

## Configuration

Settings are environment variables, read from `.env`. All are optional except the Google
client, and an empty value means the default.

| Variable | Default | Meaning |
|---|---|---|
| `GOOGLE_CLIENT_ID` | none | Your OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | none | Your OAuth client secret |
| `OAUTH_REDIRECT_URI` | `http://localhost:8080/oauth/callback` | Where Google returns after sign-in |
| `ALLOWED_HOSTS` | none | Extra host names or addresses you browse to, comma separated |
| `TZ` | your Google account's time zone | Time zone used to group days |
| `SYNC_INTERVAL_MINUTES` | `60` | Time between syncs, 5 to 1440 |
| `BACKFILL_START` | membership start, else 90 days ago | Oldest date (`YYYY-MM-DD`) of history to fetch |
| `BACKFILL_STEP_DELAY_SECONDS` | `1` | Pause between history fetch steps, 0 to 3600 |
| `BACKUP_ENABLED` | `true` | `false` turns off nightly backups |
| `BACKUP_TIME` | `03:00` | Time of the nightly backup, `HH:MM` |
| `BACKUP_KEEP` | `3` | Newest backups to keep, at least 1 |
| `BACKUP_KEEP_WEEKLY` | `4` | Also keep the newest of this many earlier weeks; `0` for none |
| `BACKUP_DIR` | `backups` in the data folder | A path inside the container; outside `/data` it needs its own volume |
| `DEMO` | `false` | `true` shows made-up data; Google sync and backups are off |
| `UID`, `GID` | `1000` | User the container runs as (Compose only) |

`docker-compose.yml` fixes these inside the container. Set them yourself only when running
without Compose.

| Variable | Default | In Compose |
|---|---|---|
| `HOST` | `127.0.0.1` | `0.0.0.0` |
| `PORT` | `8080` | `8080` |
| `DATA_DIR` | `./data` | `/data` |

Instead of the two Google variables, you can save the client's downloaded JSON as
`data/credentials.json`. If both are present, the variables win.

Personal settings (sex, waist, activity answers, maximum heart rate, sleep need, work days) are set
on the **Settings** screen, not here.

### Access from other devices

The port is published to this machine only. To reach the dashboard from your LAN, change
the port line in `docker-compose.yml` to `"8080:8080"` and list the name or address you
browse to in `ALLOWED_HOSTS` (for example `nas.local,192.168.1.5`).

## What you get

| Tab | Contents |
|---|---|
| **Home** | Today's scores, steps, time asleep and resting heart rate against your 7-day average, last night's sleep, latest workout, a trend chart, your profile, a notice for a recent atrial fibrillation result or irregular rhythm notification, and the vitals watch's warning or alert |
| **Sleep** | Latest night's timeline, time awake, awakenings, time to fall asleep and in bed after waking, stages over time, efficiency, regularity, overnight SpO₂, skin temperature, breathing rate by stage, social jetlag, bedtime and wake spread, sleep debt, naps |
| **Heart rhythm** | ECG recordings with the device's result and waveform; irregular rhythm notifications. Not a diagnosis |
| **Recovery** | Vitals watch, HRV status, overnight HRV, Recovery breakdown and history, resting heart rate, respiratory rate, SpO₂ and its nightly range, deep-sleep HRV, non-REM heart rate, HRV entropy |
| **Training** | Daily load and its averages, heart rate zones including Google's, workouts with steps and pace, fitness age and VO₂peak estimate, and Google's VO₂ max |
| **Activity** | Steps, steps by hour, distance, calories, active and sedentary time, active minutes by intensity, active zone minutes |
| **Day** | One day's heart rate, steps per hour and wear time |
| **Body** | Weight, BMI and body fat |
| **Trends** | Weekly and monthly averages and averages by day of the week; the time range does not apply |
| **Info** | How each score is calculated, its limits and references |

A card says so when your device or account has no data for it. The header has the time
range, a date, **Refresh now**, **Export**, **Settings**, light and dark themes and the
Google connection.

**Pick a day** with the date in the header to see your data as of that day: chart ranges
end on it, Home and Training show its scores, the workout list stops there and the Day tab
shows it. **Latest**, or reloading the page, returns to the newest data. The Heart rhythm
tab and the heart rhythm notice are not affected.

**Scores** are wellness estimates, not medical advice: HRV status, Recovery, Sleep, Sleep
Regularity Index, Load, Fitness age and wear time. See [Scores](docs/how-it-works.md#scores).

**Export** downloads any stored data as CSV or JSON. See [Export](docs/how-it-works.md#export).

## Backups

Everything is in one SQLite database, `data/health.db`. The app backs it up every night to
`data/backups/health-YYYYMMDDTHHMMSSZ.db.gz` (time in UTC), and at startup if the newest
backup is over 24 hours old.

> **Backups on the same disk do not survive its loss.** Copying them to another machine or
> drive is up to you.

- **Included:** synced data, scores and your settings. Not encrypted.
- **Not included:** `token.json`, `credentials.json` and `.env`.
- **Retention:** the newest `BACKUP_KEEP`, plus the newest of each of `BACKUP_KEEP_WEEKLY`
  earlier weeks. If a new backup is under half the size of an earlier one, nothing is
  deleted and the page warns you, until you remove the larger files or the data grows back.
- **By hand:** **Export** has **Back up now** and **Download latest**.
- **One folder per instance:** do not share `BACKUP_DIR` between two copies of the app.

More detail is in [How it works](docs/how-it-works.md#backups).

### Restore

Run these in the folder with `docker-compose.yml`, using your backup's file name. **Run
them one at a time and stop if one fails.** If you are restoring because data was lost,
first copy the good backup somewhere else so that retention cannot remove it.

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

- The file steps run inside the container so the database belongs to the app's user. Do
  not unpack it with `sudo`: the app cannot write a root-owned `health.db`.
- If you start the app with another `UID` / `GID`, use those numbers instead of `1000:1000`.
- The current database is moved to `data/before-restore-…`, not deleted. Delete that folder
  once you are satisfied. Its `-wal`, `-shm` and `-journal` files must not stay beside the
  restored database, which they could corrupt.
- If your `BACKUP_DIR` is elsewhere, copy the file into `data/backups/` first.
- **On a new machine:** set up `.env`, put the backup in `data/backups/`, and end with
  `docker compose up -d health`. `docker compose stop` does nothing there. Then
  connect to Google again.

## Security

- **No login.** By default only this machine can reach the app. If you use a Cloudflare
  Tunnel, put **Cloudflare Access** in front: a plain tunnel is public.
- Export and backup downloads are open to anyone who can reach the port.
- The server answers only requests whose `Host` is `localhost`, `127.0.0.1`, `[::1]`, the
  host of `OAUTH_REDIRECT_URI`, or one in `ALLOWED_HOSTS`. Others get 403, which stops other
  websites reaching the app through DNS rebinding.
- `.env` holds your client secret, and `data/` your health database and sign-in token. Both
  are git-ignored. Never commit or share them.

## Development

Plain Node.js with no build step and one runtime dependency (`google-auth-library`). The
page is hand-written HTML, CSS, JavaScript and SVG.

### Tests

Node 22.16 or newer is required. To run the tests in Docker:

```bash
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/app -w /app node:24-slim sh -c "npm ci && npm test"
```

With a suitable Node installed: `npm ci && npm test`. One test file:
`node --test tests/core/formulas.test.js`.

`npm run lint` checks the code with Biome.

The browser smoke test opens every tab of a demo-mode server in Chromium, and fails on
browser errors and failed requests. It needs no credentials and uses port 8137:

```bash
npx playwright install --with-deps chromium   # once
npm run test:e2e
```

### Run without Compose

```bash
npm ci
DATA_DIR=./dev-data PORT=8081 node --env-file=.env src/server/server.js
```

Use a separate data folder, as above, so that two servers never share a database. Google
sign-in on another port needs a matching `OAUTH_REDIRECT_URI`.

### Build the image from source

In a clone of the repository:

```bash
cp .env.example .env      # fill in the Google client
mkdir -p data
docker compose up -d --build
```

Run the last command again after changing the source.

### Layout

| Path | Role |
|---|---|
| `src/server/` | HTTP server and API, schedulers, backups, configuration |
| `src/google/` | OAuth and Google Health API calls |
| `src/sync/` | Chooses what to fetch and stores it |
| `src/store/` | SQLite database |
| `src/core/` | Scores, baselines, dates, tab data, export |
| `src/demo/` | The made-up data of demo mode |
| `public/` | The page: `renderer.js` (shell), `charts.js`, `tabs/`, `api.js`, `info-content.js` |
| `scripts/probe.js` | Records Google response shapes with personal values replaced |
| `tests/` | Tests, in folders matching the source |
| `docs/` | How it works, API notes, design specs, plans and research |

### Conventions

- Write a failing test first. Tests never call Google.
- The page has a strict Content Security Policy: no inline scripts or styles.
- A missing input gives no score, never a default.
- A new page file must be added to the static file list in `src/server/config.js`.
- One test runs the [Restore](#restore) commands from this README, so keep them working.

### CI and releases

Pushes to `main` and pull requests run the tests on Node 22.16 and 24, the lint (warnings
fail it), the browser test and a Docker build. To release, set `version` in
`package.json`, merge, and push a matching tag such as `1.0.0`.

### Further reading

- [How it works](docs/how-it-works.md): sync, scores, export and backup details
- [Google Health API notes](docs/google-health-api.md)
- [Sources check](docs/research/2026-12-03-sources-check.md) for the score formulas
