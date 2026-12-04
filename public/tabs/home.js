// Home: today's scores, last night, activity, the latest workout and one trend.
(() => {
  const { h } = UI;

  // [value, label, source, unit, colour class]
  const TRENDS = [
    ['Scores', [
      ['recovery', 'Recovery', 'scores', '', 'c-good'], ['sleep', 'Sleep score', 'scores', '', 'c-sleep'],
      ['sri', 'Sleep regularity', 'scores', '', 'c-sleep'], ['load', 'Load (0–21)', 'scores', '', 'c-load'],
      ['trimp', 'TRIMP', 'scores', '', 'c-load'], ['fitnessAge', 'Fitness age', 'scores', 'years', 'c-good'],
      ['vo2', 'VO₂peak estimate', 'scores', 'mL/kg/min', 'c-good'],
    ]],
    ['Vitals', [
      ['hrv', 'HRV', 'metrics', 'ms', 'c-accent'], ['restingHr', 'Resting heart rate', 'metrics', 'bpm', 'c-hr'],
      ['spo2', 'SpO₂', 'metrics', '%', 'c-accent'], ['respiratoryRate', 'Respiratory rate', 'metrics', 'breaths/min', 'c-sleep'],
    ]],
    ['Activity', [
      ['steps', 'Steps', 'metrics', 'steps', 'c-load'], ['activeEnergyKcal', 'Active energy', 'metrics', 'kcal', 'c-warn'],
      ['hrAvg', 'Average heart rate', 'metrics', 'bpm', 'c-hr'], ['azmTotal', 'Active zone minutes', 'metrics', 'min', 'c-load'],
      ['sleepAsleepMin', 'Time asleep', 'metrics', 'min', 'c-sleep'],
    ]],
  ];
  const METRICS = TRENDS.flatMap(([, list]) => list);
  let chosen = 'recovery';

  function noticeBox(notice) {
    const text = UI.noticeText(notice);
    return text && h('div', { class: 'alert', role: 'note' }, [
      h('span', { text: '⚠', 'aria-hidden': 'true' }),
      h('p', {}, [`Heart rhythm: ${text} This app does not diagnose; talk to a doctor if you are concerned. `,
        h('a', { href: '#rhythm', text: 'Open Heart rhythm' })]),
    ]);
  }

  // Only a warning or alert is shown here; the card on Recovery has the rest.
  function vitalsBox(vitals) {
    const notice = UI.vitalsNotice(vitals);
    return notice && h('div', { class: `alert vitals-${vitals.level}`, role: 'note' }, [
      h('span', { text: '⚠', 'aria-hidden': 'true' }),
      h('p', {}, [`${notice.word} for ${UI.fmtDate(vitals.date)}: ${notice.title} ${notice.causes} `,
        h('a', { href: '#recovery', text: 'Open Recovery' })]),
    ]);
  }

  function scoreCards(scores, profile, ctx) {
    const t = scores?.today;
    const { recovery, sleep, load, fitnessAge: fit, hrvStatus: hrv } = t?.detail || {};
    const loadMissing = load?.missing || [];
    const fitMissing = fit?.missing || [];
    const age = Number(profile?.age);
    const to = (id, name) => ({ href: '#' + id, text: `${name} details →` });
    const base = { openInfo: ctx.openInfo };
    const settings = (value, missing) => (value == null && UI.needsSettings(missing) ? ctx.onSettings : null);
    return h('div', { class: 'grid gauges' }, [
      UI.hrvCard(hrv, { ...base, link: to('recovery', 'HRV') }),
      UI.gaugeCard({
        ...base, label: 'Recovery', infoKey: 'recovery', value: t?.recovery ?? null, max: 100,
        category: recovery?.category, link: to('recovery', 'Recovery'),
        subs: [t?.recovery == null ? 'Needs a few days of HRV, resting HR or sleep history' : null, 'app estimate'],
      }),
      UI.gaugeCard({
        ...base, label: 'Sleep', infoKey: 'sleep', value: t?.sleep ?? null, max: 100, cls: 'ring-sleep',
        link: to('sleep', 'Sleep'),
        subs: [t?.sleep == null ? 'No sleep data for this day' : `${UI.fmtDuration(sleep?.asleepMin)} asleep`],
      }),
      UI.gaugeCard({
        ...base, label: 'Load', infoKey: 'load', value: t?.load ?? null, max: 21, cls: 'ring-load',
        link: to('training', 'Load'), onSettings: settings(t?.load, loadMissing),
        subs: [t?.load != null ? `of 21 · TRIMP ${t.trimp}`
          : loadMissing.length ? UI.missingText(loadMissing) : 'No load yet'],
      }),
      UI.gaugeCard({
        ...base, label: 'Fitness age', infoKey: 'fitnessAge', value: t?.fitnessAge ?? null, max: 75, unit: 'yr',
        cls: 'ring-high', link: to('training', 'Fitness'), onSettings: settings(t?.fitnessAge, fitMissing),
        subs: t?.fitnessAge != null
          ? [fit?.range ? `estimate · range ${fit.range.low}–${fit.range.high}` : 'estimate',
            age > 0 ? `your age ${age}` : null]
          : [fitMissing.length ? UI.missingText(fitMissing) : 'No estimate yet'],
      }),
    ]);
  }

  // Each value of the compared day beside the mean of the 7 days before it.
  function compareCard({ date, headline, steps, sleep, restingHr }) {
    // Today by the browser's clock, as on the Day tab.
    const isToday = date === new Date().toLocaleDateString('en-CA');
    const item = (label, m, fmt, places, unit, note) => {
      let text = 'needs 3 earlier days';
      if (m.average != null) {
        const step = 10 ** places;
        const by = m.difference == null ? null : Math.round(m.difference * step) / step;
        const mean = fmt(Math.round(m.average * step) / step);
        text = by == null ? `average ${mean}`
          : by === 0 ? `same as ${mean}`
            : `${fmt(Math.abs(by))} ${by > 0 ? 'above' : 'below'} ${mean}`;
      }
      return UI.stat(label, m.current == null ? '—' : fmt(m.current), unit,
        note && m.current != null ? `${note} · ${text}` : text);
    };
    const card = UI.card('vs your 7-day average', { sub: UI.fmtDate(date), wide: true });
    card.append(
      headline ? h('p', { text: headline }) : '',
      UI.stats([
        item('Steps', steps, UI.fmtNum, 0, 'steps', isToday ? 'so far' : null),
        item('Time asleep', sleep, UI.fmtDuration, 0),
        item('Resting heart rate', restingHr, UI.fmtNum, 1, 'bpm'),
      ]),
    );
    return card;
  }

  const linkTo = (card, id, text) => { card.append(h('a', { class: 'card-link', href: '#' + id, text })); return card; };

  // The latest main sleep; naps are never "last night".
  function lastNight(nights, device) {
    const card = UI.card('Last night’s sleep');
    const s = nights.filter((n) => n.start).at(-1);
    if (!s) card.append(UI.emptyState('No sleep recorded', 'Wear your tracker overnight and it will appear after the next sync.', { icon: '☾' }));
    else {
      card.append(
        h('div', { class: 'value', text: UI.fmtDuration(s.asleepMin ?? s.durationMin) }, [h('span', { class: 'unit', text: 'asleep' })]),
        h('p', { class: 'sub', text: `${UI.fmtDate(s.end)} · ${UI.fmtClock(s.start)} – ${UI.fmtClock(s.end)} · ${UI.fmtDuration(s.durationMin)} in bed${device ? ` · ${device}` : ''}` }),
        UI.stageSummary(s.stages),
      );
    }
    return linkTo(card, 'sleep', 'Sleep details →');
  }

  function seriesCard(title, metric, cls, unit, tab, linkText) {
    const card = UI.card(title);
    const latest = metric?.latest;
    if (!latest) card.append(UI.emptyState('No data yet', `No ${title.toLowerCase()} in this range.`));
    else {
      card.append(
        h('div', { class: 'value', text: latest.value.toLocaleString(undefined, { maximumFractionDigits: 1 }) }, [
          h('span', { class: 'unit', text: unit })]),
        h('p', { class: 'sub', text: UI.fmtDate(latest.date) + (latest.device ? ` · ${latest.device}` : '') }),
        UI.sparkline(metric.series, cls, title) || '',
      );
    }
    return linkTo(card, tab, linkText);
  }

  function latestWorkout(workout) {
    const card = UI.card('Latest workout');
    if (!workout) card.append(UI.emptyState('No workouts yet', 'Exercises your tracker records will show here.'));
    else {
      card.append(
        h('div', { class: 'value small', text: workout.displayName || UI.titleCase(workout.type) || 'Workout' }),
        h('p', { class: 'sub', text: `${UI.fmtDate(workout.start)} · ${UI.fmtClock(workout.start)}` }),
        UI.stats([
          UI.stat('Duration', UI.fmtDuration(workout.durationMin)),
          UI.stat('Calories', UI.fmtNum(workout.calories), 'kcal'),
          UI.stat('Average HR', UI.fmtNum(workout.avgHr), 'bpm'),
        ]),
      );
    }
    return linkTo(card, 'training', 'All workouts →');
  }

  function profileCard(profile = {}, device) {
    const stride = (mm) => (mm ? `${(mm / 10).toFixed(1)} cm` : null);
    const rows = [
      ['Age', profile.age], ['Member since', profile.memberSince && UI.fmtDateYear(profile.memberSince.slice(0, 10))],
      ['Walking stride', stride(profile.walkingStrideMm)], ['Running stride', stride(profile.runningStrideMm)],
      ['Device', device],
    ].filter(([, value]) => value != null && value !== false && value !== '');
    const card = UI.card('Profile', { wide: true });
    card.append(rows.length ? UI.stats(rows.map(([label, value]) => UI.stat(label, String(value))))
      : UI.emptyState('No profile details yet', 'They come from your Google account at the next sync.'));
    return card;
  }

  function trendCard(trends, age) {
    const card = UI.card(null, { wide: true });
    const select = h('select', { id: 'trend-metric' }, TRENDS.map(([group, list]) => (
      h('optgroup', { label: group }, list.map(([value, label]) => h('option', { value, text: label }))))));
    select.value = chosen;
    const body = h('div');
    const draw = () => {
      const [key, label, source, unit, cls] = METRICS.find((m) => m[0] === chosen);
      const points = UI.calendarSeries(trends[source], (r) => r[key]);
      const known = points.filter((p) => p.value != null);
      const values = known.map((p) => p.value);
      const summary = values.length ? UI.stats([
        UI.stat('Latest', UI.fmtNum(values.at(-1)), unit),
        UI.stat('Average', UI.fmtNum(values.reduce((a, b) => a + b, 0) / values.length), unit),
        UI.stat('Range', `${UI.fmtNum(Math.min(...values))}–${UI.fmtNum(Math.max(...values))}`, unit),
      ]) : '';
      // Your age beside fitness age; the average beside vitals and activity.
      const reference = key === 'fitnessAge' ? (age > 0 ? { name: 'Your age', value: age } : null)
        : source === 'metrics' && values.length
          ? { name: 'Average', value: values.reduce((a, b) => a + b, 0) / values.length } : null;
      body.replaceChildren(summary, UI.lineChart({
        title: label, unit, reference, x: points.map((p) => p.date),
        series: [{ name: label, values: points.map((p) => p.value), cls }],
      }));
    };
    select.addEventListener('change', () => { chosen = select.value; draw(); });
    card.append(h('label', { class: 'field' }, ['Measure', select]), body);
    draw();
    return card;
  }

  UI.registerTab('home', {
    async load(api, { days, date }) {
      const [insights, trends, workouts, sleep] = await Promise.all([
        UI.ok(api.getCachedInsights({ days, date })), UI.ok(api.getTrends({ days, date })),
        UI.ok(api.getWorkouts({ limit: 1, offset: 0, date })), UI.ok(api.getSleep({ days, date })),
      ]);
      return { insights, trends, workout: workouts.workouts[0], nights: sleep.nights };
    },
    render(root, { insights, trends, workout, nights }, ctx) {
      // With a heart rhythm notice but no daily rows, `dashboard` is null.
      const { dashboard, scores, notice, compare, vitals } = insights || {};
      root.append(noticeBox(notice) || '', vitalsBox(vitals) || '');
      if (!dashboard && !workout && !nights.length) {
        root.append(ctx.date ? UI.noDataForDay(ctx.date) : UI.emptyState('No data to show yet',
          'Your scores, sleep, activity and workouts appear here after the first sync. Wear the tracker, sync it with the Fitbit app, then choose Refresh now.',
          { big: true, icon: '⌚' }));
        return;
      }
      const device = dashboard?.sleep.latest?.device || dashboard?.recovery.restingHeartRate.latest?.device;
      root.append(
        UI.section(scores?.date ? `Scores · ${UI.fmtDate(scores.date)}` : 'Scores'),
        scoreCards(scores, dashboard?.profile, { ...ctx, onSettings: ctx.openSettings }),
        ...(compare ? [UI.section('Compared with your average'), h('div', { class: 'grid' }, [compareCard(compare)])] : []),
        UI.section('Latest'),
        h('div', { class: 'grid' }, [
          lastNight(nights, device),
          seriesCard('Steps', dashboard?.activity.steps, 'load', 'steps', 'activity', 'Activity details →'),
          seriesCard('Resting heart rate', dashboard?.recovery.restingHeartRate, 'hr', 'bpm', 'recovery', 'Recovery details →'),
          latestWorkout(workout),
        ]),
        UI.section('Trend'),
        trendCard(trends, Number(dashboard?.profile.age)),
        UI.section('Profile'),
        profileCard(dashboard?.profile, device),
      );
    },
  });
})();
