// Sleep: last night's timeline, long-term trends, regularity and overnight vitals.
(() => {
  const { h, svg } = UI;
  const LEVELS = ['AWAKE', 'LIGHT', 'REM', 'DEEP']; // top to bottom
  const NAMES = Object.fromEntries(UI.STAGES.map((s) => [s.type, s.name]));
  const FILLS = { AWAKE: 'c-awake', LIGHT: 'c-light', REM: 'c-rem', DEEP: 'c-deep' };

  const hourText = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

  // The stage-by-time graph of one night.
  function timeline(night) {
    const segments = UI.sleepSegments(night);
    if (!segments.length) return h('p', { class: 'sub', text: 'No stage-by-time record for this night.' });
    const totalMin = Math.max(1, night.durationMin || Math.ceil(segments.at(-1).endMin));
    const startMs = Date.parse(night.start);
    const W = 1000, H = 122;
    const levelY = { AWAKE: 20, LIGHT: 48, REM: 76, DEEP: 104 };
    const x = (min) => (min / totalMin) * W;
    const hours = [];
    if (Number.isFinite(startMs)) {
      for (let ms = new Date(startMs).setMinutes(0, 0, 0) + 3600000; ms < startMs + totalMin * 60000; ms += 3600000) {
        hours.push({ ms, min: (ms - startMs) / 60000 });
      }
    }

    const crosshair = svg('line', { x1: 0, x2: 0, y1: 0, y2: H, class: 'sleep-graph-crosshair', 'vector-effect': 'non-scaling-stroke' });
    let path = '';
    segments.forEach((seg, i) => {
      const y = levelY[seg.type] || 48;
      path += `${i ? ' L' : 'M'} ${x(seg.startMin)} ${y} L ${x(seg.endMin)} ${y}`;
    });
    const graph = svg('svg', {
      viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'sleep-graph-svg', role: 'img',
      'aria-label': `Sleep stages from ${UI.fmtClock(night.start)} to ${UI.fmtClock(night.end)}`,
    }, [
      ...Object.values(levelY).map((y) => svg('line', { x1: 0, x2: W, y1: y, y2: y, class: 'sleep-graph-grid', 'vector-effect': 'non-scaling-stroke' })),
      ...hours.map((t) => svg('line', { x1: x(t.min), x2: x(t.min), y1: 0, y2: H, class: 'sleep-graph-hour-tick', 'vector-effect': 'non-scaling-stroke' })),
      ...segments.map((seg) => svg('rect', {
        x: x(seg.startMin), y: 0, width: Math.max(1, x(seg.endMin - seg.startMin)), height: H,
        class: `sleep-graph-band ${FILLS[seg.type] || 'c-awake'}`,
      })),
      svg('path', { d: path, class: 'sleep-graph-line' }),
      crosshair,
    ]);

    const tooltip = h('div', { class: 'sleep-graph-tooltip', hidden: true });
    const area = h('div', { class: 'sleep-graph-svg-wrap' }, [graph, tooltip]);
    area.addEventListener('pointermove', (e) => {
      const box = graph.getBoundingClientRect();
      const at = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
      const min = at * totalMin;
      crosshair.setAttribute('x1', at * W);
      crosshair.setAttribute('x2', at * W);
      crosshair.style.display = 'inline';
      const stage = segments.find((s) => min >= s.startMin && min < s.endMin)?.type;
      tooltip.textContent = [hourText(startMs + min * 60000), NAMES[stage]].filter(Boolean).join(' · ');
      tooltip.hidden = false;
      tooltip.style.left = `${Math.max(40, Math.min(box.width - 40, at * box.width))}px`;
    });
    area.addEventListener('pointerleave', () => {
      crosshair.style.display = 'none';
      tooltip.hidden = true;
    });

    // Hour labels thin out as the graph gets narrower.
    const axis = UI.responsive((width) => {
      const every = Math.max(1, Math.ceil(hours.length / Math.max(2, Math.floor(width / 70))));
      return [
        h('span', { class: 'at-start', text: UI.fmtClock(night.start) }),
        ...hours.filter((t, i) => i % every === 0 && t.min / totalMin > 0.05 && t.min / totalMin < 0.95).map((t) => {
          const label = h('span', { text: hourText(t.ms) });
          label.style.left = `${(t.min / totalMin) * 100}%`;
          return label;
        }),
        h('span', { class: 'at-end', text: UI.fmtClock(night.end) }),
      ];
    }, 'sleep-graph-x');

    return h('div', { class: 'sleep-graph' }, [
      h('div', { class: 'sleep-graph-title', text: 'Sleep timeline' }),
      h('div', { class: 'sleep-graph-body' }, [
        h('div', { class: 'sleep-graph-y', 'aria-hidden': 'true' }, LEVELS.map((l) => h('span', { text: NAMES[l] }))),
        area,
      ]),
      axis,
      UI.dataTable(['Stage', 'From', 'To'], () => segments.map((s) => [NAMES[s.type] || s.type,
        hourText(startMs + s.startMin * 60000), hourText(startMs + s.endMin * 60000)]), 'Sleep stages of the night'),
    ]);
  }

  function nightCard(night) {
    const card = UI.card('Latest night', { wide: true });
    const awakeMin = night.stages.AWAKE;
    const segments = night.stageTimeline || [];
    card.append(
      UI.stats([
        UI.stat('Asleep', UI.fmtDuration(night.asleepMin)),
        UI.stat('In bed', UI.fmtDuration(night.durationMin)),
        awakeMin != null && UI.stat('Time awake', UI.fmtDuration(awakeMin)),
        segments.length > 0 && UI.stat('Awakenings', String(segments.filter((s) => s.type === 'AWAKE').length)),
        night.toSleepMin != null && UI.stat('Time to fall asleep', UI.fmtDuration(night.toSleepMin)),
        night.afterWakeMin != null && UI.stat('In bed after waking', UI.fmtDuration(night.afterWakeMin)),
        UI.stat('Bedtime to wake', `${UI.fmtClock(night.start)} – ${UI.fmtClock(night.end)}`, null, UI.fmtDate(night.end)),
      ]),
      timeline(night) || '',
      UI.stageSummary(night.stages),
    );
    return card;
  }

  function stageChart(nights) {
    const card = UI.card('Sleep stages over time');
    const byDate = new Map(nights.filter((n) => Object.keys(n.stages).length).map((n) => [n.date, n.stages]));
    if (!byDate.size) return UI.emptyCard('Sleep stages over time', 'No night in this range reported stages.');
    const dates = nights.length ? UI.datesBetween(nights[0].date, nights.at(-1).date) : [];
    card.append(UI.barChart({
      title: 'Time in each stage', unit: 'hours', x: dates, valueFormat: (v) => UI.fmtDuration(v == null ? null : v * 60),
      series: UI.STAGES.map((s) => ({
        name: s.name, cls: s.cls, pattern: s.pattern,
        values: dates.map((d) => (byDate.get(d)?.[s.type] != null ? byDate.get(d)[s.type] / 60 : null)),
      })),
    }));
    return card;
  }

  function efficiencyChart(nights) {
    const card = UI.card('Sleep efficiency');
    const points = UI.calendarSeries(nights, (n) => n.efficiency);
    card.append(UI.lineChart({
      title: 'Efficiency', unit: '% of time in bed asleep', x: points.map((p) => p.date),
      series: [{ name: 'Efficiency', values: points.map((p) => p.value), cls: 'c-sleep' }],
    }));
    return card;
  }

  function averagesCard(averages) {
    if (!averages.nights) return UI.emptyCard('Averages', 'No main sleep in this range.');
    const card = UI.card('Averages', { sub: `Over ${averages.nights} night${averages.nights === 1 ? '' : 's'}` });
    card.append(
      UI.stats([
        UI.stat('Asleep', UI.fmtDuration(averages.asleepMin)),
        UI.stat('In bed', UI.fmtDuration(averages.durationMin)),
        UI.stat('Efficiency', UI.fmtNum(averages.efficiency), '%'),
      ]),
      UI.stageSummary(averages.stages),
    );
    return card;
  }

  // ---------- timing ----------
  const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
  // A time of day given in minutes after midnight.
  const clockText = (min) => (min == null ? '—' : hourText(new Date(2000, 0, 1, 0, min).getTime()));
  const spanText = (days, date) => (date ? `in the ${days} days up to ${UI.fmtDate(date)}` : `in the last ${days} days`);

  // A card of one timing analysis over the `days` dates up to `end`: its stats,
  // or why it has none.
  function timingCard(title, key, ctx, { days, end, items, why }) {
    const opts = {
      extra: UI.infoButton(title, key, ctx.openInfo),
      sub: end ? `Last ${days} days, ending ${UI.fmtDate(end)}` : `Last ${days} days`,
    };
    if (why) return UI.emptyCard(title, why, opts);
    const card = UI.card(title, opts);
    card.append(UI.stats(items));
    return card;
  }

  function jetlagCard({ minutes, freeMid, workMid, freeNights, workNights }, { workDays, end }, ctx) {
    const missing = [[3 - freeNights, 'more free night'], [5 - workNights, 'more work night']]
      .filter(([n]) => n > 0).map(([n, noun]) => count(n, noun));
    let why = null;
    if (workDays && (!workDays.length || workDays.length === 7)) why = 'Needs both work days and free days. Set them in Settings.';
    // 28 days hold each weekday 4 times, so one work day never gives 5 nights.
    else if (workDays && workDays.length * 4 < 5) why = 'Needs at least 2 work days a week. Set them in Settings.';
    else if (missing.length) why = `Needs ${missing.join(' and ')} ${spanText(28, end)}.`;
    else if (minutes == null) why = `No average: sleep times ${spanText(28, end)} are spread all round the clock.`;
    return timingCard('Social jetlag', 'socialJetlag', ctx, { days: 28, end, why, items: [
      UI.stat('Difference', UI.fmtDuration(minutes)),
      UI.stat('Mid-sleep, free days', clockText(freeMid), null, count(freeNights, 'night')),
      UI.stat('Mid-sleep, work days', clockText(workMid), null, count(workNights, 'night')),
    ] });
  }

  function spreadCard({ onsetSdMin, wakeSdMin, nights }, { end }, ctx) {
    let why = null;
    if (nights < 7) why = `Needs ${count(7 - nights, 'more night')} ${spanText(28, end)}.`;
    else if (onsetSdMin == null && wakeSdMin == null) why = `No average: sleep times ${spanText(28, end)} are spread all round the clock.`;
    const spread = (min) => (min == null ? '—' : `±${UI.fmtDuration(min)}`);
    return timingCard('Bedtime and wake spread', 'sleepSpread', ctx, { days: 28, end, why, items: [
      UI.stat('Bedtime', spread(onsetSdMin)),
      UI.stat('Wake time', spread(wakeSdMin)),
    ] });
  }

  function debtCard({ minutes, days }, { end }, ctx) {
    let why = null;
    if (days < 10) why = `Needs ${10 - days} more ${10 - days === 1 ? 'day' : 'days'} with sleep data ${spanText(14, end)}.`;
    else if (minutes == null) why = 'No sleep need to compare with. Set it in Settings.';
    return timingCard('Sleep debt', 'sleepDebt', ctx, { days: 14, end, why, items: [
      UI.stat('Shortfall', UI.fmtDuration(minutes), null,
        `${count(days, 'day')} with data`),
    ] });
  }

  // One row per noon-to-noon day; filled where asleep.
  function regularityCard({ days, sri }, ctx) {
    const title = 'Sleep regularity';
    if (!days.length) return UI.emptyCard(title, 'Needs recorded sleep.');
    const card = UI.card(title, { wide: true, extra: UI.infoButton('Sleep Regularity Index', 'sri', ctx.openInfo) });
    card.append(
      UI.stats([UI.stat('Regularity index (latest 7 days)', UI.fmtNum(sri), 'of 100',
        sri == null ? 'Needs at least 5 days with sleep data' : null)]),
      h('p', { class: 'chart-unit', text: `Asleep times, noon to noon, last ${days.length} days (filled = asleep)` }),
    );
    const noon = new Date(2000, 0, 1, 12).getTime();
    const clock = (min) => hourText(noon + min * 60000);
    card.append(UI.responsive((width) => {
      const left = 52, right = 18, row = 14, top = 4;
      const plot = Math.max(10, width - left - right);
      const height = top + days.length * row + 36;
      const x = (min) => left + (min / 1440) * plot;
      const root = svg('svg', { width, height, role: 'img', 'aria-label': `Sleep and wake times of ${days.length} days, noon to noon. The values are listed below.` });
      days.forEach((day, i) => {
        const y = top + i * row;
        root.append(svg('rect', { x: left, y: y + 1, width: plot, height: row - 3, class: 'reg-row' }));
        if (i % 2 === (days.length - 1) % 2) {
          root.append(svg('text', { x: left - 6, y: y + 10, 'text-anchor': 'end', class: 'chart-label', text: UI.fmtDate(day.date) }));
        }
        if (!day.hasData) root.append(svg('text', { x: left + plot / 2, y: y + 10, 'text-anchor': 'middle', class: 'chart-label', text: 'no data' }));
        for (const [from, to] of day.asleep) {
          root.append(svg('rect', { x: x(from), y: y + 1, width: Math.max(1, x(to) - x(from)), height: row - 3, class: 'reg-asleep',
            'data-tip': `${UI.fmtDate(day.date)}: asleep ${clock(from)} – ${clock(to)}` }));
        }
      });
      const bottom = top + days.length * row;
      for (let min = 0; min <= 1440; min += 360) {
        root.append(
          svg('line', { x1: x(min), x2: x(min), y1: top, y2: bottom, class: 'chart-grid' }),
          svg('text', {
            x: x(min), y: bottom + 14, class: 'chart-label', 'text-anchor': min === 1440 ? 'end' : 'middle',
            text: new Date(noon + min * 60000).toLocaleTimeString(undefined, { hour: 'numeric' }),
          }),
        );
      }
      root.append(svg('text', { x: left + plot / 2, y: bottom + 31, 'text-anchor': 'middle', class: 'chart-label', text: 'Time of day' }));
      return root;
    }));
    card.append(UI.dataTable(['Day', 'Asleep'], () => [...days].reverse().map((d) => [UI.fmtDate(d.date),
      d.hasData ? d.asleep.map(([a, b]) => `${clock(a)}–${clock(b)}`).join(', ') : 'no data']), 'Asleep times per day'));
    return card;
  }

  function spo2Card(samples) {
    if (!samples.length) return UI.emptyCard('Overnight SpO₂', 'No oxygen readings during the latest night.');
    const card = UI.card('Overnight SpO₂');
    card.append(UI.lineChart({
      title: 'SpO₂ during the latest night', unit: '%', time: true, maxGap: 15 * 60000, x: samples.map((s) => Date.parse(s.ts)),
      series: [{ name: 'SpO₂', values: samples.map((s) => s.value), cls: 'c-accent' }],
    }));
    return card;
  }

  const BREATHS = [
    { key: 'full', name: 'Whole night', cls: 'c-text', dash: true },
    { key: 'deep', name: 'Deep', cls: 'c-deep', marker: 'circle' },
    { key: 'light', name: 'Light', cls: 'c-light', stroke: 'dotted', marker: 'square' },
    { key: 'rem', name: 'REM', cls: 'c-rem', stroke: 'dash-dot', marker: 'triangle' },
  ];

  function breathingCard(rows) {
    const title = 'Breathing rate by sleep stage';
    if (!rows.length) return UI.emptyCard(title, 'Measured during sleep. Needs one night with the tracker on in this range.');
    const card = UI.card(title);
    const dates = UI.calendarSeries(rows, () => 0).map((p) => p.date);
    const byDate = new Map(rows.map((r) => [r.date, r]));
    card.append(UI.lineChart({
      title: 'Breathing rate', unit: 'breaths/min', x: dates,
      series: BREATHS.map(({ key, ...s }) => ({ ...s, values: dates.map((d) => byDate.get(d)?.[key] ?? null) })),
    }));
    return card;
  }

  function skinCard(rows) {
    if (!rows.length) return UI.emptyCard('Skin temperature', 'No nightly skin temperature in this range.');
    const card = UI.card('Skin temperature');
    const dates = UI.calendarSeries(rows, (r) => r.value).map((p) => p.date);
    const byDate = new Map(rows.map((r) => [r.date, r]));
    card.append(UI.lineChart({
      title: 'Nightly skin temperature', unit: '°C', x: dates,
      series: [
        { name: 'Nightly', values: dates.map((d) => byDate.get(d)?.value ?? null), cls: 'c-hr' },
        { name: 'Baseline', values: dates.map((d) => byDate.get(d)?.baseline ?? null), cls: 'c-text', dash: true },
      ],
    }));
    return card;
  }

  UI.registerTab('sleep', {
    load: (api, { days, date }) => UI.ok(api.getSleep({ days, date })),
    render(root, sleep, ctx) {
      const { nights, averages, regularity, timing, spo2Night, skinTemp, respSleep, timeline: stageTimeline } = sleep;
      const main = nights.filter((n) => n.start);
      if (!nights.length && !skinTemp.length && !respSleep?.length && !regularity.days.length) {
        root.append(ctx.date ? UI.noDataForDay(ctx.date) : UI.emptyState('No sleep recorded in this range',
          'Wear your tracker overnight. Your sleep timeline, stages, efficiency, regularity, overnight SpO₂ and skin temperature will then appear here.',
          { big: true, icon: '☾' }));
        return;
      }
      const night = main.at(-1);
      const naps = nights.flatMap((n) => n.naps.map((nap) => ({ ...nap, date: n.date })));
      const napCard = naps.length ? UI.card('Naps', { wide: true }) : null;
      napCard?.append(UI.table(['Date', 'From', 'To', 'Asleep'], naps.reverse().map((n) => [
        UI.fmtDate(n.date), UI.fmtClock(n.start), UI.fmtClock(n.end), UI.fmtDuration(n.asleepMin)]), 'Naps'));
      root.append(
        h('div', { class: 'grid charts' }, [
          night ? nightCard({ ...night, stageTimeline }) : null,
          stageChart(main),
          efficiencyChart(main),
          averagesCard(averages),
          timing ? jetlagCard(timing.jetlag, timing, ctx) : null,
          timing ? spreadCard(timing.spread, timing, ctx) : null,
          timing ? debtCard(timing.debt, timing, ctx) : null,
          spo2Card(spo2Night),
          skinCard(skinTemp),
          breathingCard(respSleep || []),
          regularityCard(regularity, ctx),
          napCard,
        ]),
      );
    },
  });
})();
