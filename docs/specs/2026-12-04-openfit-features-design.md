# Features taken from openfit: design

Source of ideas: <https://github.com/FlavioAdamo/openfit> (read at `132d0fb`). Only behaviour is
taken; no code is copied.

## Scope

### Phase 1: show what is already stored
- Workouts table: **Steps** and **Pace** columns. Pace is active time (else duration) divided by
  distance, shown as `m:ss /km`.
- Activity tab: daily active minutes split into light, moderate and vigorous, and a daily
  **Active zone minutes** chart. The per-zone chart already on Training is not duplicated.
- Sleep tab, latest night: time awake and number of awakenings, from the stored stages.

### Phase 2: fetch new fields
| Stored field | Google source |
|---|---|
| `hrvDeepRmssd` | `dailyHeartRateVariability.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds` |
| `hrvEntropy` | `dailyHeartRateVariability.entropy` |
| `nonRemHr` | `dailyHeartRateVariability.nonRemHeartRateBeatsPerMinute` (int64 string) |
| `spo2Low`, `spo2High` | `dailyOxygenSaturation.lowerBoundPercentage`, `upperBoundPercentage` |
| `toSleepMin`, `afterWakeMin` | `sleep.summary.minutesToFallAsleep`, `minutesAfterWakeUp` (int64 strings) |
| `vo2MaxDevice` | `daily-vo2-max` list, `dailyVo2Max.vo2Max` |
| `bodyFatPct` | `body-fat` daily rollup, `bodyFatPercentageAvg` |

The field names were checked against Google's v4 discovery schema on 2026-12-04. The data type
IDs and the rollup response key `bodyFat` come from openfit and are untested on a real account.
No new OAuth scope.

Shown on: Sleep (fall asleep, after waking), Recovery (deep-sleep HRV, non-REM heart rate,
entropy, SpO₂ range), Training (Google's VO₂ max beside the app's estimate), Body (body fat).
All are included in export.

**One-time refetch.** History already fetched lacks these fields, so after the update the app
queues it again through the existing retry queue. It runs after the normal history fetch and is
not reported as refused by Google.

### Phase 3: dashboard behaviour
**Compare to your average.** Home shows steps, time asleep and resting heart rate against the
mean of the 7 calendar days before the shown day, once at least 3 of them have a value. Today's
steps are marked "so far". One headline at most, in this order:
1. Time asleep is 60 minutes or more under the sleep need setting.
2. Resting heart rate is 4 bpm or more above the average, with at least 4 days of data.

**Pick any day.** A date control in the header, with a "Latest" button. Chart ranges end on that
day, Home and Training show that day's scores, the workout list stops there and the Day tab
shows it (its Previous and Next buttons move the header date). A reload returns to the latest.
The heart rhythm notice and the Heart rhythm tab are not affected.

### Phase 4: demo mode
`DEMO=true` starts the app on a new temporary database of made-up data (90 days). Google sync,
history fetch, sign-in and backups are off, and the real data folder is not opened. The page
says it is showing made-up data. `DEMO` accepts `true` or `false`, default `false`.

## Errors
- A refused new data type is handled like other refused types; the cards say there is no data.
- A missing value is stored as absent, never as zero.
- A bad `date` parameter is a 400.

## Testing
A failing test first for each change. No test calls Google. A browser check of the changed tabs
in both themes.

## Not included
Goals, food and water logs, blood glucose, body temperature, floors, hiding empty sections,
encryption, Google name and photo, a release.

## Known limits
- The sleep regularity strip for a past day may include the start of the following night.
- A history fetch that finishes while a past day is shown may not redraw the page by itself.

## Later TODO
- AI health chat: wanted at some point, not part of this work.
