# How it works

## Sync

- The server syncs at startup and then hourly (`SYNC_INTERVAL_MINUTES`). **Refresh now** syncs immediately.
- Opening the page only reads the local database.
- The first sync fetches 90 days of daily data. Later ones fetch the last 3 days, or
  everything since the last complete sync if that is longer ago, up to 90 days. Days
  older than that, after a longer time offline, are fetched by the history fetch.
- Heart rate, steps, SpO₂ and HRV samples start from yesterday (two days back in the daily
  re-fetch); older samples come from the history fetch.
- If part of a sync fails, the rest is saved and the same period is fetched again.
- After a sync, older history is fetched in small steps, newest first, down to
  `BACKFILL_START`. Years of history can take hours. A restart resumes where it
  stopped, and an error pauses it until the next sync.
- A data type that Google refuses during the history fetch is asked for again on a
  later day, 30 days at a time over the whole refused range, and the header names it
  until then.
- After an update that stores new fields (HRV, SpO₂ and sleep detail, Google's VO₂
  max, body fat, breathing rate by sleep stage, Google's heart rate zones and the
  time in them), history already fetched is fetched once more, 30 days at a time,
  after the normal history fetch. The header does not report it as refused by Google.
- Connecting a different Google account starts the history fetch over. Data already
  stored from the other account is not removed.
- A time zone change files stored sleep under its new dates and recalculates every
  score. Scores are also recalculated after an update that changes them, and after
  saving settings. This runs in batches; the page stays usable meanwhile.
- Irregular rhythm notifications are all fetched at every sync.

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

Enter sex, waist, activity answers, max heart rate, sleep need and work days in
**Settings**. Saving recalculates your history. The **ⓘ** buttons give a short summary with the
latest inputs and a link to the full entry on the Info tab.

### Sleep timing

Computed over the days ending on the date shown. Bedtime, wake time and mid-sleep
come from main sleeps, not naps, and are averaged around the clock, so 23:30 and
00:30 average to midnight.

- **Social jetlag** (adapted from research) — the gap between mean mid-sleep on free
  and work nights over 28 days, with at least 3 free and 5 work nights. A night is a
  work night if the date it ends on is a work day. It needs at least one free day and
  at least 2 work days a week.
- **Bedtime and wake spread** (adapted from research) — the standard deviation of
  sleep onset and of wake time over 28 days, with at least 7 nights.
- **Sleep debt** (app estimate) — each day's shortfall against your sleep need, added
  up over 14 days, naps counting as sleep. A longer sleep does not repay it. It needs
  10 days with data; missing days are not counted.

### Vitals watch

Adapted from research. Your usual is the median daily resting heart rate of the 90
days before the two days tested, from at least 7.

- **Alert:** both of two consecutive days are 4 bpm or more above it.
- **Warning:** both are 3 bpm or more above it.
- Otherwise the Recovery card says "No warning". A missing day or too short a history
  gives no result.

The two days end on the date shown, or on the day before if it has no resting heart
rate. In the latest view a result older than yesterday is dropped. The later day's
respiratory rate and HRV are shown as standard deviations from the mean of the 30
days before (at least 14); they never change the result. It is not a diagnosis:
stress, alcohol, travel and hard exercise can cause a warning or alert.

### Trends

App estimates, ending on the date shown; the header's time range does not apply.

- **Weekly and monthly averages** of steps, time asleep, resting HR, HRV, active zone
  minutes, load and weight: the last 26 weeks (Monday to Sunday) and 12 months, and
  this month against last. A week needs 3 days with the measure and a month 5.
- **By day of the week**, over 12 weeks: time asleep, bedtime, wake time, sleep
  efficiency, sleep score, Recovery, resting HR, HRV, load, steps and active zone
  minutes, with work days marked. Nights count on the day they end. A weekday needs
  4 values. Bedtime and wake time are in the table only, not in the measure list.

Time asleep, efficiency, bedtime and wake time use main sleeps. Today's unfinished
steps, active zone minutes and load are left out.

## Comparison

Home sets steps, time asleep and resting heart rate of one day, the newest with data
up to the day shown, against the mean of the 7 calendar days before it. A mean needs at
least 3 of those days with a value. Today's steps are marked "so far".

A headline is shown when time asleep is 60 minutes or more under your sleep need
setting. Home also shows the vitals watch notice, for a warning or alert.

## Export

**Export** downloads stored data as CSV or JSON, optionally between two dates:
daily metrics, scores, sleep sessions, workouts, heart rate by minute, steps by
minute, SpO₂ readings, HRV samples, weight and height, ECG recordings (with waveforms) and
irregular rhythm notifications. The same files come from
`/api/export?dataset=&format=csv|json&from=&to=`, with `dataset` one of `daily`,
`scores`, `sleep`, `workouts`, `heart-rate`, `steps`, `spo2`, `hrv-samples`, `body`, `ecg`, `irn`.
In CSV, text that starts like a spreadsheet formula gets a leading `'`. ECG CSV has
one row per waveform sample (`sample`, `value`), with the recording's details
repeated; a 30-second recording is about 7,500 rows, so use the dates to stay within
a spreadsheet's row limit. JSON keeps one record per ECG. The page fetches the whole
file before saving it, so a failed export is shown and nothing is saved. Closing the
dialog while it prepares cancels the export.

Exports need HTTP/1.1, and an HTTP/1.0 request gets a 505, because a streamed
HTTP/1.0 body cannot show that it was cut short. Behind nginx, set
`proxy_http_version 1.1;`.

## Backups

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
