// Recovery: HRV status against its normal band, overnight vitals and what made
// up the latest Recovery score.
(() => {
  const { h, svg } = UI;
  const NAMES = { hrv: 'HRV', restingHr: 'Resting heart rate', sleep: 'Time asleep', respiratoryRate: 'Respiratory rate' };

  function hrvTrend(series, scores, ctx) {
    const title = 'HRV: 7-day trend and normal range';
    const rows = new Map();
    for (const r of series) rows.set(r.date, { date: r.date, value: r.value });
    for (const s of scores) {
      const d = s.detail?.hrvStatus;
      if (d?.mean7Ms == null && d?.lowMs == null) continue;
      rows.set(s.date, { ...rows.get(s.date), date: s.date, mean: d.mean7Ms, low: d.lowMs, high: d.highMs });
    }
    if (!rows.size) return UI.emptyCard(title, 'No HRV readings yet. They come from sleep with the tracker on; the normal range needs at least 14 readings.', { wide: true });
    const dates = UI.calendarSeries([...rows.values()], () => 0).map((p) => p.date);
    const column = (key) => dates.map((d) => rows.get(d)?.[key] ?? null);
    const card = UI.card(title, { wide: true, extra: UI.infoButton('HRV status', 'hrvStatus', ctx.openInfo) });
    card.append(UI.lineChart({
      title: 'Heart rate variability', unit: 'ms', x: dates, height: 250,
      series: [
        { name: 'Daily HRV', values: column('value'), cls: 'c-accent', pointsOnly: true },
        { name: '7-day mean', values: column('mean'), cls: 'c-text' },
      ],
      band: { name: 'Normal range', low: column('low'), high: column('high') },
    }));
    return card;
  }

  // `night` is the latest main sleep, which may be before the date shown.
  function overnightHrv(samples, night) {
    const title = 'Overnight HRV';
    const sub = night && `Night ending ${UI.fmtDate(night.date)}`;
    const known = samples.filter((s) => s.rmssd != null);
    if (!known.length) {
      const why = night ? 'none during the latest night' : 'no night was recorded in this range';
      return UI.emptyCard(title, `Needs one night with HRV readings: ${why}.`, { sub });
    }
    const card = UI.card(title, { sub });
    card.append(UI.lineChart({
      title: 'HRV (RMSSD) during the latest night', unit: 'ms', time: true, maxGap: 15 * 60000,
      x: known.map((s) => Date.parse(s.ts)),
      series: [{ name: 'RMSSD', values: known.map((s) => s.rmssd), cls: 'c-accent' }],
    }));
    return card;
  }

  // Each signal's distance from your own baseline; right of the middle is better.
  function breakdown(today, ctx) {
    const title = 'Recovery breakdown';
    const detail = today?.detail?.recovery;
    const card = UI.card(title, { extra: UI.infoButton('Recovery', 'recovery', ctx.openInfo) });
    if (!detail?.components?.length) {
      card.append(UI.emptyState('No Recovery score yet', 'It needs a few days of HRV, resting heart rate or sleep history to compare against.'));
      return card;
    }
    card.append(
      UI.stats([UI.stat(`Recovery · ${UI.fmtDate(today.date)}`, UI.fmtNum(today.recovery), 'of 99', `${detail.category} · app estimate`)]),
      h('ul', { class: 'contrib' }, detail.components.map((c) => {
        const reach = (Math.min(Math.abs(c.z), 3) / 3) * 50;
        const effect = c.z > 0 ? '▲ helps' : c.z < 0 ? '▼ lowers' : '● typical';
        return h('li', {}, [
          h('div', { class: 'contrib-head' }, [
            h('strong', { text: NAMES[c.key] || c.key }),
            h('span', { text: `${effect} · ${c.z > 0 ? '+' : ''}${c.z} SD · weight ${c.weight}` }),
          ]),
          svg('svg', { 'aria-hidden': 'true' }, [
            svg('rect', { x: '0', y: 3, width: '100%', height: 4, class: 'ring-track reg-row' }),
            svg('rect', { x: `${c.z >= 0 ? 50 : 50 - reach}%`, y: 1, width: `${reach}%`, height: 8, class: c.z >= 0 ? 'contrib-up' : 'contrib-down' }),
            svg('line', { x1: '50%', x2: '50%', y1: 0, y2: 10, class: 'contrib-axis' }),
          ]),
        ]);
      })),
      h('p', { class: 'sub', text: 'SD: distance from your previous 30 days. Positive is the better direction for that signal.' }),
    );
    return card;
  }

  // Why there is no level: too short a baseline, else the night before is missing.
  function vitalsMissing({ baselineNights, nights: [previous] }) {
    const more = 7 - baselineNights;
    return more > 0
      ? `Needs ${more} more night${more === 1 ? '' : 's'} of resting heart rate in the 90 days before ${UI.fmtDate(previous.date)}.`
      : `No resting heart rate for ${UI.fmtDate(previous.date)}, the night before. Both nights are needed.`;
  }

  // A context value of the day, with its distance from your usual.
  function contextStat(label, { value, z, count }, unit) {
    const short = 14 - count;
    const against = value == null ? 'none this day'
      : z != null ? `${z > 0 ? '+' : ''}${z} SD from usual`
        : short > 0 ? `needs ${short} more earlier day${short === 1 ? '' : 's'}` : 'no variation to compare with';
    return UI.stat(label, value == null ? '—' : UI.fmtNum(value), unit, against);
  }

  function vitalsCard(vitals, ctx) {
    const title = 'Vitals watch';
    const card = UI.card(title, {
      wide: true, extra: UI.infoButton(title, 'vitalsWatch', ctx.openInfo),
      sub: vitals && `Result for ${UI.fmtDate(vitals.date)} · resting heart rate`,
    });
    if (!vitals) {
      const cause = ctx.date ? 'No resting heart rate recent enough to give a result for the shown date.'
        : 'No recent resting heart rate data.';
      card.append(UI.emptyState('No data yet',
        `${cause} In general, it needs resting heart rate on two nights in a row and on at least 7 earlier nights.`));
      return card;
    }
    const { level, baselineBpm, baselineNights, nights, context } = vitals;
    const notice = UI.vitalsNotice(vitals);
    if (notice) {
      card.append(
        h('p', { class: `badge vitals-flag vitals-${level}`, text: `⚠ ${notice.word}` }),
        h('p', { class: 'vitals-text' }, [h('strong', { text: notice.title }), ` ${notice.causes}`]),
      );
    } else if (level === 'normal') {
      card.append(h('p', { class: 'vitals-text', text: 'No warning: resting heart rate was not 3 bpm or more above your usual on both days.' }));
    } else card.append(UI.emptyState('No result yet', vitalsMissing(vitals)));
    card.append(
      UI.stats([
        ...nights.map((n) => UI.stat(UI.fmtDate(n.date), n.restingHr == null ? '—' : UI.fmtNum(n.restingHr), 'bpm')),
        baselineBpm != null && UI.stat('Usual', UI.fmtNum(baselineBpm), 'bpm', `median of ${baselineNights} days`),
      ]),
      h('p', { class: 'sub vitals-context', text: `${UI.fmtDate(vitals.date)} against the 30 days before. These do not change the result.` }),
      UI.stats([
        contextStat('Respiratory rate', context.respiratoryRate, 'breaths/min'),
        contextStat('HRV', context.hrv, 'ms'),
      ]),
    );
    return card;
  }

  function metricChart(title, series, unit, cls, emptyText, extra) {
    if (!series?.length) return UI.emptyCard(title, emptyText);
    const points = UI.calendarSeries(series, (r) => r.value);
    const card = UI.card(title, { extra, sub: `Latest ${[UI.fmtNum(series[0].value), unit].filter(Boolean).join(' ')} on ${UI.fmtDate(series[0].date)}` });
    card.append(UI.lineChart({
      title, unit, x: points.map((p) => p.date),
      series: [{ name: title, values: points.map((p) => p.value), cls }],
    }));
    return card;
  }

  // Daily records (oldest first) as one metric's series, newest first.
  const seriesOf = (records, key) => records.filter((r) => r[key] != null)
    .map((r) => ({ date: r.date, value: r[key] })).reverse();

  // The daily average within the lowest and highest readings of the night.
  function spo2Range(records) {
    const title = 'SpO₂ range';
    const bounded = (r) => r?.spo2Low != null && r.spo2High != null;
    const latest = records.filter(bounded).at(-1);
    if (!latest) return UI.emptyCard(title, 'Measured during sleep. No range in these days.');
    const rows = new Map(records.filter((r) => bounded(r) || r.spo2 != null).map((r) => [r.date, r]));
    const dates = UI.calendarSeries([...rows.values()], () => 0).map((p) => p.date);
    const column = (key) => dates.map((d) => rows.get(d)?.[key] ?? null);
    const bound = (key) => dates.map((d) => (bounded(rows.get(d)) ? rows.get(d)[key] : null));
    const card = UI.card(title, {
      sub: `Latest ${UI.fmtNum(latest.spo2Low)}–${UI.fmtNum(latest.spo2High)} % on ${UI.fmtDate(latest.date)}`,
    });
    card.append(UI.lineChart({
      title, unit: '%', x: dates,
      series: [{ name: 'Average', values: column('spo2'), cls: 'c-accent' }],
      band: { name: 'Range', low: bound('spo2Low'), high: bound('spo2High') },
    }));
    return card;
  }

  UI.registerTab('recovery', {
    async load(api, { days, date }) {
      const [insights, trends, sleep] = await Promise.all([
        UI.ok(api.getCachedInsights({ days, date })), UI.ok(api.getTrends({ days, date })),
        UI.ok(api.getSleep({ days, date })),
      ]);
      return { insights, records: trends.metrics, hrvNight: sleep.hrvNight || [],
        night: sleep.nights?.filter((n) => n.start).at(-1) };
    },
    render(root, { insights: data, records, hrvNight, night }, ctx) {
      if (!data?.dashboard) {
        root.append(ctx.date ? UI.noDataForDay(ctx.date) : UI.emptyState('No recovery data yet',
          'HRV status, resting heart rate, respiratory rate, SpO₂ and your Recovery score appear here after your tracker has synced.',
          { big: true, icon: '♡' }));
        return;
      }
      const { dashboard: { recovery }, scores } = data;
      const scored = UI.calendarSeries(scores.series, (s) => s.recovery);
      const scoreCard = UI.card('Recovery over time');
      scoreCard.append(UI.lineChart({
        title: 'Recovery', unit: 'score 1–99', x: scored.map((p) => p.date),
        series: [{ name: 'Recovery', values: scored.map((p) => p.value), cls: 'c-good' }],
      }));
      root.append(h('div', { class: 'grid charts' }, [
        vitalsCard(data.vitals, ctx),
        h('div', { class: 'wide grid gauges' }, [UI.hrvCard(scores.today?.detail?.hrvStatus, { openInfo: ctx.openInfo })]),
        hrvTrend(recovery.hrv.series, scores.series, ctx),
        overnightHrv(hrvNight, night),
        breakdown(scores.today, ctx),
        scoreCard,
        metricChart('Resting heart rate', recovery.restingHeartRate.series, 'bpm', 'c-hr', 'No resting heart rate in this range.',
          UI.infoButton('Resting heart rate', 'restingHr', ctx.openInfo)),
        metricChart('Respiratory rate', recovery.respiratoryRate.series, 'breaths/min', 'c-sleep', 'Measured during sleep. None in this range.'),
        metricChart('SpO₂', recovery.spo2.series, '%', 'c-accent', 'Measured during sleep. None in this range.'),
        spo2Range(records),
        metricChart('Deep-sleep HRV', seriesOf(records, 'hrvDeepRmssd'), 'ms', 'c-accent', 'Measured during deep sleep. None in this range.'),
        metricChart('Non-REM heart rate', seriesOf(records, 'nonRemHr'), 'bpm', 'c-hr', 'Measured during sleep. None in this range.'),
        metricChart('HRV entropy', seriesOf(records, 'hrvEntropy'), '', 'c-sleep', 'Measured during sleep. None in this range.'),
      ]));
    },
  });
})();
