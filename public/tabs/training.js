// Training: load and its averages, heart rate zones, workouts and fitness.
(() => {
  const { h } = UI;
  const PAGE = 10;
  const ZONES = [
    { key: 'fat', name: 'Fat burn', cls: 'c-fat' },
    { key: 'cardio', name: 'Cardio', cls: 'c-cardio', pattern: 'diagonal' },
    { key: 'peak', name: 'Peak', cls: 'c-peak', pattern: 'dots' },
  ];
  const GOOGLE_ZONES = [
    { key: 'light', name: 'Light', cls: 'c-good' },
    { key: 'moderate', name: 'Moderate', cls: 'c-fat', pattern: 'lines' },
    { key: 'vigorous', name: 'Vigorous', cls: 'c-cardio', pattern: 'diagonal' },
    { key: 'peak', name: 'Peak', cls: 'c-peak', pattern: 'dots' },
  ];
  let offset = 0; // the workout page, kept across redraws
  let shownDate = null; // the date that page belongs to
  const pageRequest = UI.latestOnly();

  function loadCards(rows, ctx) {
    const x = rows.map((r) => r.date);
    const column = (key) => rows.map((r) => r[key]);
    const daily = UI.card('Daily load', { extra: UI.infoButton('Load', 'load', ctx.openInfo) });
    daily.append(UI.barChart({
      title: 'Load per day', unit: '0–21', x, series: [{ name: 'Load', values: column('load'), cls: 'c-load' }],
    }));
    const averages = UI.card('Load averages', { sub: 'Exponentially weighted. A day without heart rate has no value.' });
    averages.append(UI.lineChart({
      title: 'Average load', unit: '0–21', x,
      series: [
        { name: '7-day', values: column('load7'), cls: 'c-load' },
        { name: '28-day', values: column('load28'), cls: 'c-warn', dash: true },
      ],
    }));
    return [daily, averages];
  }

  function zoneCard(rows) {
    const card = UI.card('Heart rate zones', { wide: true });
    card.append(UI.barChart({
      title: 'Time in zones', unit: 'minutes', x: rows.map((r) => r.date),
      series: ZONES.map((z) => ({ name: z.name, cls: z.cls, pattern: z.pattern, values: rows.map((r) => r.zones[z.key]) })),
    }));
    return card;
  }

  // A zone's limits; either one may be missing.
  function bpmText(zone) {
    const { min = null, max = null } = zone || {};
    if (min != null && max != null) return `${min}–${max}`;
    if (min != null) return `from ${min}`;
    return max != null ? `up to ${max}` : '—';
  }

  function googleZoneCard(rows) {
    const title = 'Time in Google’s heart rate zones';
    const latest = rows.filter((r) => r.hrZones).at(-1);
    if (!latest && !rows.some((r) => r.zoneMin)) {
      return UI.emptyCard(title, 'Needs one day of heart rate zone data in this range.', { wide: true });
    }
    const card = UI.card(title, { wide: true });
    if (latest) {
      card.append(
        h('p', { class: 'sub', text: `Zone limits on ${UI.fmtDate(latest.date)}` }),
        UI.stats(GOOGLE_ZONES.map((z) => UI.stat(z.name, bpmText(latest.hrZones[z.key]), 'bpm'))),
      );
    }
    card.append(UI.barChart({
      title: 'Time in Google’s zones', unit: 'minutes', x: rows.map((r) => r.date),
      series: GOOGLE_ZONES.map((z) => ({
        name: z.name, cls: z.cls, pattern: z.pattern, values: rows.map((r) => r.zoneMin?.[z.key] ?? null),
      })),
    }));
    return card;
  }

  function fitnessCard(scores, rows, ctx) {
    const card = UI.card('Fitness age and VO₂peak estimate', {
      wide: true, extra: UI.infoButton('Fitness age', 'fitnessAge', ctx.openInfo),
    });
    const fit = scores?.today?.detail?.fitnessAge;
    if (fit?.value == null) {
      const missing = fit?.missing || [];
      card.append(UI.emptyState('No estimate yet', missing.length ? UI.missingText(missing) + '.' : 'It needs your settings and resting heart rate.'));
      if (UI.needsSettings(missing)) {
        const button = h('button', { type: 'button', class: 'gauge-action', text: 'Open settings' });
        button.addEventListener('click', ctx.openSettings);
        card.append(button);
      }
    } else {
      card.append(UI.stats([
        UI.stat('Fitness age', String(fit.value), 'years', fit.range && `likely range ${fit.range.low}–${fit.range.high}`),
        UI.stat('VO₂peak estimate', UI.fmtNum(fit.vo2), 'mL/kg/min', [
          fit.vo2Range && `likely range ${UI.fmtNum(fit.vo2Range.low)}–${UI.fmtNum(fit.vo2Range.high)}`,
          `as of ${UI.fmtDate(scores.today.date)}`,
        ].filter(Boolean).join(' · ')),
      ]));
    }
    const device = rows.filter((r) => r.vo2Device != null).at(-1);
    if (device) {
      card.append(UI.stats([
        UI.stat('VO₂ max (Google)', UI.fmtNum(device.vo2Device), 'mL/kg/min', `as of ${UI.fmtDate(device.date)}`),
      ]));
    }
    if (rows.some((r) => r.vo2 != null)) {
      card.append(UI.lineChart({
        title: 'VO₂peak estimate', unit: 'mL/kg/min', x: rows.map((r) => r.date),
        series: [{ name: 'VO₂peak', values: rows.map((r) => r.vo2), cls: 'c-good' }],
      }));
    }
    return card;
  }

  // `at` is the page `first` was read for; a click may have moved on since.
  function workoutCard(first, at, ctx) {
    const card = UI.card('Workouts', { wide: true });
    if (!first.total) {
      card.append(UI.emptyState('No workouts yet', 'Exercises your tracker records will be listed here.'));
      return card;
    }
    const body = h('div');
    card.append(body);
    const km = (m) => (m == null ? '—' : `${UI.fmtNum(m / 1000)} km`);
    const zones = (z) => (z ? [z.light, z.moderate, z.vigorous, z.peak].map((v) => (v == null ? '—' : v)).join(' / ') : '—');

    let drawn = at;
    const { date } = ctx;
    const draw = ({ total, workouts }) => {
      const page = UI.pageInfo(total, PAGE, drawn);
      const button = (id, text, enabled, step) => {
        const el = h('button', { type: 'button', id, text, disabled: !enabled });
        el.addEventListener('click', () => go(page.offset + step, id));
        return el;
      };
      body.replaceChildren(
        UI.table(
          ['Type', 'Date', 'Time', 'Duration', 'Distance', 'Steps', 'Pace', 'Calories', 'Avg HR', 'Zone min (light/mod/vig/peak)'],
          workouts.map((w) => [
            w.displayName || UI.titleCase(w.type) || 'Workout', UI.fmtDateYear(w.start), UI.fmtClock(w.start),
            UI.fmtDuration(w.durationMin), km(w.distanceM), UI.fmtNum(w.steps), UI.paceText(w), w.calories != null ? `${Math.round(w.calories)} kcal` : '—',
            w.avgHr ? `${w.avgHr} bpm` : '—', zones(w.zones),
          ]),
          'Workouts, newest first',
        ),
        h('div', { class: 'pager' }, [
          h('span', { text: `${page.from}–${page.to} of ${total}`, role: 'status' }),
          h('div', {}, [
            button('workouts-newer', '← Newer', page.prev, -PAGE),
            button('workouts-older', 'Older →', page.next, PAGE),
          ]),
        ]),
      );
    };

    const error = h('p', { class: 'sub', role: 'alert', hidden: true });
    card.append(error);
    // A reply that a later click has overtaken is dropped.
    async function go(next, focusId) {
      if (ctx.date !== date) return; // this card is about to be replaced
      const current = pageRequest();
      offset = next; // at once, so that a redraw meanwhile loads this page
      const res = await ctx.api.getWorkouts({ limit: PAGE, offset: next, date });
      if (!current()) return;
      error.hidden = res.success !== false;
      error.textContent = res.success === false ? res.message : '';
      if (res.success === false) { offset = drawn; return; }
      const id = focusId || (body.contains(document.activeElement) ? document.activeElement.id : '');
      drawn = next;
      draw(res.data);
      const wanted = id ? body.querySelector('#' + id) : null;
      (wanted?.disabled ? body.querySelector('.pager button:enabled') : wanted)?.focus();
    }

    draw(first);
    if (at !== offset) go(offset);
    return card;
  }

  UI.registerTab('training', {
    async load(api, { days, date = null }) {
      if (date !== shownDate) { // another day has other pages
        shownDate = date;
        offset = 0;
        pageRequest(); // drops a page still on its way
      }
      const at = offset;
      const [rows, insights, workouts] = await Promise.all([
        UI.ok(api.getTraining({ days, date })), UI.ok(api.getCachedInsights({ days: 1, date })),
        UI.ok(api.getWorkouts({ limit: PAGE, offset: at, date })),
      ]);
      if (workouts.total && at >= workouts.total) {
        offset = 0;
        return { rows, insights, at: 0, workouts: await UI.ok(api.getWorkouts({ limit: PAGE, offset: 0, date })) };
      }
      return { rows, insights, at, workouts };
    },
    render(root, { rows, insights, workouts, at = offset }, ctx) {
      if (!rows.length && !workouts.total) {
        root.append(ctx.date ? UI.noDataForDay(ctx.date) : UI.emptyState('No training data yet',
          'Daily load, heart rate zones, workouts and your fitness estimate appear here after your tracker has synced.',
          { big: true, icon: '⚡' }));
        return;
      }
      root.append(h('div', { class: 'grid charts' }, [
        ...loadCards(rows, ctx), zoneCard(rows), googleZoneCard(rows), workoutCard(workouts, at, ctx), fitnessCard(insights?.scores, rows, ctx),
      ]));
    },
  });
})();
