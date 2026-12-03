# Fitbit Health Explorer

> **Open-source WHOOP / Bevel alternative** — a free, local-first health dashboard for your **Fitbit** data.

A self-hosted web dashboard, run with Docker, that connects to the **Google Health API** (the successor to
the deprecated Fitbit Web API) and renders a **WHOOP / Bevel‑style dashboard** from your
Fitbit wearable data: **derived scores** (Recovery, Sleep, Strain, Readiness, Physio Age)
plus recovery vitals, daily activity, sleep stage timeline, and workouts — all computed
locally with no subscription fees.

Works with **Fitbit Charge 6**, **Pixel Watch**, **Fitbit Sense 2**, **Fitbit Versa 4**,
and any device that syncs to the Google Health API.

![Fitbit Health Explorer — Dashboard Preview](docs/images/preview.png)

### Why?

- 🆓 **Free** — no monthly subscription like WHOOP ($30/mo) or Bevel
- 🔒 **Private** — data is stored on your own machine; the only outside service is Google
- 📊 **Detailed** — sleep timeline graph with hover crosshair, stage breakdown, trend charts
- ⚡ **Fast** — pages load from a local database that syncs hourly
- 🎨 **Beautiful** — liquid-glass UI with light/dark mode

### Keywords & Comparisons

Fitbit dashboard, WHOOP alternative, Bevel alternative, free WHOOP, open source health dashboard,
Fitbit recovery score, Fitbit sleep score, Fitbit strain score, Fitbit readiness score,
HRV tracking, sleep stages, Google Health API, Fitbit Charge 6 dashboard, Pixel Watch dashboard,
health metrics, wearable analytics, quantified self, biometrics dashboard.

---

Raw metrics are synced to a local store and turned into baseline‑relative scores.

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

To reach the dashboard from your LAN, change the port line in `compose.yml` to
`"8080:8080"`.

## Security

**There is no login.** Anyone who can reach the port can read your health data and
disconnect the account. By default only this machine can reach it. If you expose it
through a Cloudflare Tunnel, put **Cloudflare Access** in front: a plain tunnel is
public.

`.env` holds your client secret. `data/` holds your health database, `token.json`
and any `credentials.json`. Both are git-ignored; never commit or share them.

## Appearance

A **liquid-glass** (glassmorphism) style with a light / dark toggle in the header.
The choice is saved in your browser.

## Sync

- The server syncs at startup and then hourly. **Refresh now** syncs immediately.
- Opening the page only reads the local database.
- The first sync fetches 90 days. Later ones fetch the last 3 days, or everything
  since the last complete sync if that is longer ago.
- If part of a sync fails, the rest is saved and the same period is fetched again.
- After a sync, older history is fetched in small steps, newest first, down to
  `BACKFILL_START`. Years of history can take hours. A restart resumes where it
  stopped, and an error pauses it until the next sync.

## Architecture

| Path | Role |
|------|------|
| `src/server/` | HTTP server and API, scheduler, configuration |
| `src/google/` | OAuth and Google Health API calls |
| `src/sync/` | Chooses what to fetch and stores it |
| `src/store/` | SQLite database |
| `src/core/` | Scores, baselines, dates, view payloads |
| `public/` | Dashboard page |
| `scripts/probe.js` | Records Google response shapes, personal values replaced |
| `tests/` | Unit tests, in matching folders |

Tests need Node 22.13 or newer, so run them in Docker:

```bash
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/app -w /app node:24-slim sh -c "npm install && npm test"
```

## Scores (baseline‑relative)

- **Recovery (0–100%)** — weighted z‑scores of HRV, resting HR, sleep, and
  respiratory rate vs a trailing 30‑day baseline, mapped through the normal CDF
  (≈50% at your baseline). Needs ~2 weeks of history before it activates.
- **Sleep (0–100%)** — duration vs need, efficiency, restorative % (deep+REM),
  and disturbances.
- **Strain (0–21)** — logarithmic cardiovascular load from active zone minutes,
  active energy, and steps (tunable constants).
- **Readiness (0–100%)** — blend of recovery, sleep, and inverse recent strain.
- **Physio Age (years)** — WHOOP-inspired estimate from recovery, sleep,
  readiness, and strain balance (best near moderate-high strain), smoothed
  across days, with a "pace of aging" multiplier.

All weights/constants live in store settings so they can be tuned without code
changes. Tap the **ⓘ** on any score gauge in the app for an in‑context
explanation of what it means, how it’s calculated, and today’s live breakdown.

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

## Scope notes

- Supporting more than 100 users requires a Google third-party security review.
