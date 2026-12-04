# Google Health API notes

Learned while building the app.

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

## Verified working data types (with a Fitbit Charge 6)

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
`irregular-rhythm-notification` (list); `daily-vo2-max` (list) and `body-fat`
(dailyRollUp); `respiratory-rate-sleep-summary`, `heart-rate-variability` and
`daily-heart-rate-zones` (list) and `time-in-heart-rate-zone` (dailyRollUp, at most
14 days a request); and the paired devices, for the tracker's battery.

The field names of those last four types come from Google's v4 discovery schema
(revision 20261203) and are untested on a real account. `scripts/probe.js` asks for
them, so the real responses can be checked.
