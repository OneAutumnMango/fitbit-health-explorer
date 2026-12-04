# Vitals watch, sleep timing, long-term trends and new Google data: design

## Scope

1. Fetch breathing rate by sleep stage, HRV samples and Google's heart rate zones.
2. Sleep timing cards: social jetlag, bedtime and wake spread, sleep debt.
3. Vitals watch.
4. A Trends tab.
5. A fuller Settings dialog with work days.

Built in this order, except that the work days setting comes before the sleep timing cards.

Everything is computed from the local store, follows the header date, has demo data, an Info
entry with its label, limits and references, and an empty state that says how many more days
or nights it needs.

## 1. New Google data

Field names are from Google's v4 discovery schema (revision 20261203), untested on a real
account. The two sample types are read from `google-wearables`, as other samples are. No new
OAuth scope.

| Data type | Method | Stored | Shown |
|---|---|---|---|
| `respiratory-rate-sleep-summary` | list | per date: breaths/min for full, deep, light, REM sleep; with several in a date, the latest | Sleep tab |
| `heart-rate-variability` | list | new table `intraday_hrv`: time, RMSSD ms, SDNN ms | Recovery tab: curve over the shown night |
| `daily-heart-rate-zones` | list | per date: min and max bpm of light, moderate, vigorous, peak | Training tab |
| `time-in-heart-rate-zone` | dailyRollUp, at most 14 days a request | per date: minutes in each zone | Training tab, beside the AZM-based zone chart |

- History already fetched is fetched once more (`FIELDS_VERSION` 2), as in the last update.
- All four are in export. `scripts/probe.js` asks for them, so real responses can be checked
  first. A refused type is handled like other refused types.

## 2. Sleep timing (Sleep tab)

Uses main sleeps (not naps). A night is a **work night** if the date it ends on is a work day.
Clock times are averaged on a circle, so 23:30 and 00:30 average to midnight.

| Card | Definition | Window and minimum | Label |
|---|---|---|---|
| Social jetlag | gap between mean mid-sleep on free and work nights [A] | 28 days; 3 free and 5 work nights | adapted from research |
| Bedtime and wake spread | standard deviation of sleep onset and of wake time [B] | 28 days; 7 nights | adapted from research |
| Sleep debt | sum of each day's shortfall against sleep need, naps counting as sleep; a longer night does not repay | 14 days; 10 with data; missing days are not counted | app estimate |

The 14-day window follows the length of the experiment in [C], which does not validate the sum.
The windows and minimums are app estimates.

## 3. Vitals watch (Recovery tab and Home)

- Baseline: median daily resting HR of the 90 days before the two nights tested, at least 7.
- **Alert:** both of the last two consecutive days are 4 bpm or more above it.
  **Warning:** both are 3 bpm or more above it. A missing day means neither [D].
- Beside it: that day's respiratory rate and HRV as standard deviations from the mean of the
  previous 30 days (at least 14). They never raise a flag [E].
- Text: "Your body looks different from usual." It never names illness as a finding. It says
  that stress, alcohol, travel and hard exercise can cause it [D][F], and that in a related
  system only 4-10% of alerts were confirmed respiratory infections [F].
- Home shows the warning or alert. It **replaces** the current "resting heart rate 4 bpm
  above the 7-day average" headline, so the two cannot disagree.
- Labelled "adapted from research": [D] derived resting HR from raw overnight data, while
  this uses Fitbit's daily value, and the 90-day window is this app's choice.

## 4. Trends tab

- Metrics: steps, time asleep, resting HR, HRV, active zone minutes, load, weight.
- Weekly averages (ISO weeks, last 26) and monthly averages (last 12), and this month
  against last month.
- A week needs 3 days with the metric and a month 5, else it is a gap. Established for steps
  only [G]; for other metrics it is an app estimate. Today's partial steps, active zone
  minutes and load are left out.
- The header's time range does not apply.

### By day of the week
- Average per weekday, Monday to Sunday, over the 12 weeks ending on the shown date, with
  work days marked.
- Metrics: time asleep, bedtime, wake time, sleep efficiency, sleep score, Recovery, resting
  HR, HRV, load, steps, active zone minutes. Weight is left out.
- Sleep, Recovery, resting HR and HRV go by the date the night **ends** on, so "Saturday" is
  Friday night. The card says so. Bedtime and wake time use main sleeps and average on a circle.
- A weekday needs 4 values (app estimate), else it is a gap showing how many it has. Today's
  partial steps, load and active zone minutes are left out.
- Descriptive only: no "best day" or advice. Weekday differences in sleep length and timing
  are common [H]; for the other metrics no research was checked.

## 5. Settings

- Sections: **About you** (sex, waist, max heart rate), **Activity** (the three activity
  answers), **Sleep and schedule** (sleep need, work days).
- Work days: seven checkboxes. New setting `workDays`, unique integers 0 (Sunday) to 6,
  default Monday to Friday. None or all ticked is allowed; social jetlag then says it needs
  both kinds of night.

## Testing
A failing test first for each change. No test calls Google. A browser check of changed tabs
and the dialog in both themes. New page files go in the static list in `src/server/config.js`.

## Not included
- Shift work and rotating rosters: work days repeat weekly, and day sleep is not handled.
- Holidays and one-off days off.
- Skin temperature or SpO₂ flags, personal bests, relationships between
  metrics, journal tags.

## Known limits
- A new tracker leaves most cards empty for the first weeks.
- Alcohol or a late night can raise the vitals watch.
- A long-lasting rise in resting HR slowly becomes the new baseline.

## References
- [A] Caliandro et al. 2021, review giving Wittmann's formula: <https://pmc.ncbi.nlm.nih.gov/articles/PMC8707256/>
- [B] Sletten et al. 2023, National Sleep Foundation consensus (abstract): <https://pubmed.ncbi.nlm.nih.gov/37684151/>
- [C] Van Dongen et al. 2003 (abstract): <https://pubmed.ncbi.nlm.nih.gov/12683469/>
- [D] Alavi et al. 2022: <https://europepmc.org/article/PMC/PMC8799466>
- [E] Natarajan et al. 2020: <https://europepmc.org/article/PMC/PMC7705652>
- [F] Esmaeilpour et al. 2024: <https://europepmc.org/article/PMC/PMC11292157>
- [G] Yao et al. 2021: <https://europepmc.org/article/PMC/PMC8100112>
- [H] Scott et al. 2025 (abstract): <https://pubmed.ncbi.nlm.nih.gov/40220318/>
