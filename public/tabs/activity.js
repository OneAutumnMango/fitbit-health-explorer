// Activity: steps, the step heatmap, distance, calories, active against
// sedentary time, activity intensity and zone minutes.
(function () {
  const { h, svg } = UI;
  const HEATMAP_MAX = 366;
  const HOURS = Array.from({ length: 24 }, (_, i) => i);

  const average = (values) => {
    const known = values.filter(Number.isFinite);
    return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
  };

  // A card with one bar per calendar date; empty without any value.
  function barCard(title, rows, { unit, series, emptyText, extra, valueFormat }) {
    const dates = UI.calendarSeries(rows, () => 0).map((p) => p.date);
    const byDate = new Map(rows.map((r) => [r.date, r]));
    const columns = series.map(({ pick, ...s }) => ({
      ...s, values: dates.map((d) => (byDate.has(d) ? pick(byDate.get(d)) ?? null : null)),
    }));
    if (!columns.some((c) => c.values.some(Number.isFinite))) return UI.emptyCard(title, emptyText, { extra });
    const card = UI.card(title, { extra });
    card.append(
      UI.stats(columns.map((c) => UI.stat(
        columns.length > 1 ? `${c.name}, daily average` : 'Daily average',
        (valueFormat || UI.fmtNum)(average(c.values)), valueFormat ? null : unit))),
      UI.barChart({ title, unit, x: dates, series: columns, valueFormat }),
    );
    return card;
  }

  // One row per day, newest on top; darker cells have more steps.
  function heatmap(days, range) {
    const title = 'Steps by hour';
    if (!days.length) return UI.emptyCard(title, 'Needs step samples by minute.', { wide: true });
    const rows = [...days].reverse();
    const max = Math.max(1, ...rows.flatMap((d) => d.hours.filter(Number.isFinite)));
    const capped = range === 'all' || Number(range) > HEATMAP_MAX;
    const card = UI.card(title, {
      wide: true,
      sub: `${rows.length} days, newest first. Darker means more steps; an outline means no data.${capped ? ` The heatmap shows at most ${HEATMAP_MAX} days.` : ''}`,
    });
    card.append(UI.legend([{ name: 'No data', cls: 'heat-none', kind: 'box' }, { name: 'No steps', cls: 'heat-zero', kind: 'box' },
      { name: `Up to ${UI.fmtNum(max)} steps in an hour`, cls: 'heat-steps', kind: 'box' }]));
    const box = UI.responsive((width) => {
      const left = 52, right = 4, row = 14, top = 18;
      const cell = Math.max(4, (width - left - right - 12) / 24);
      const height = top + rows.length * row;
      const root = svg('svg', {
        width: left + 24 * cell + right, height, role: 'img',
        'aria-label': `Steps per hour of ${rows.length} days. The values are listed below.`,
      });
      for (let hour = 0; hour < 24; hour += 6) {
        root.append(svg('text', { x: left + hour * cell, y: 12, class: 'chart-label', text: `${hour}:00` }));
      }
      rows.forEach((day, i) => {
        const y = top + i * row;
        if (i % 2 === 0) root.append(svg('text', { x: left - 6, y: y + 10, 'text-anchor': 'end', class: 'chart-label', text: UI.fmtDate(day.date) }));
        day.hours.forEach((steps, hour) => {
          const kind = steps == null ? 'heat-none' : steps ? 'heat-steps' : 'heat-zero';
          root.append(svg('rect', {
            x: left + hour * cell, y: y + 1, width: cell - 1, height: row - 2, class: kind,
            'data-tip': `${UI.fmtDate(day.date)} ${hour}:00: ${steps == null ? 'no data' : `${steps} steps`}`,
            'fill-opacity': steps ? (0.15 + 0.85 * Math.sqrt(steps / max)).toFixed(2) : null,
          }));
        });
      });
      return root;
    }, 'scroll-chart table-wrap');
    box.setAttribute('tabindex', '0');
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', 'Step heatmap');
    card.append(box, UI.dataTable(['Day', ...HOURS.map((hour) => `${hour}h`)],
      () => rows.map((d) => [UI.fmtDate(d.date), ...d.hours.map((v) => UI.fmtNum(v))]), 'Steps per hour per day'));
    return card;
  }

  UI.registerTab('activity', {
    async load(api, { days, date }) {
      const [trends, heat] = await Promise.all([
        UI.ok(api.getTrends({ days, date })), UI.ok(api.getHeatmap({ days, date })),
      ]);
      return { metrics: trends.metrics, heat: heat.days };
    },
    render(root, { metrics, heat }, ctx) {
      const has = (r) => [r.steps, r.distanceM, r.totalKcal, r.sedentaryMin, r.activeMinutes, r.azmTotal].some((v) => v != null);
      if (!metrics.some(has) && !heat.length) {
        root.append(ctx.date ? UI.noDataForDay(ctx.date) : UI.emptyState('No activity data yet',
          'Steps, distance, calories and active time appear here after your tracker has synced.',
          { big: true, icon: '👣' }));
        return;
      }
      const km = (r) => (r.distanceM == null ? null : r.distanceM / 1000);
      root.append(h('div', { class: 'grid charts' }, [
        barCard('Steps', metrics, {
          unit: 'steps', emptyText: 'No step totals in this range.',
          extra: UI.infoButton('Steps', 'steps', ctx.openInfo),
          series: [{ name: 'Steps', cls: 'c-load', pick: (r) => r.steps }],
        }),
        barCard('Distance', metrics, {
          unit: 'km', emptyText: 'No distance in this range.',
          series: [{ name: 'Distance', cls: 'c-accent', pick: km }],
        }),
        heatmap(heat, ctx.days),
        barCard('Total calories', metrics, {
          unit: 'kcal', emptyText: 'No calorie totals in this range.',
          series: [{ name: 'Total calories', cls: 'c-warn', pick: (r) => r.totalKcal }],
        }),
        barCard('Active and sedentary time', metrics, {
          unit: 'minutes', emptyText: 'No active or sedentary minutes in this range.', valueFormat: UI.fmtDuration,
          series: [
            { name: 'Active', cls: 'c-good', pick: (r) => UI.activeMinutes(r.activeMinutes) },
            { name: 'Sedentary', cls: 'c-awake', pattern: 'diagonal', pick: (r) => r.sedentaryMin },
          ],
        }),
        barCard('Active minutes by intensity', metrics, {
          unit: 'minutes', emptyText: 'No light, moderate or vigorous minutes in this range.',
          series: [
            { name: 'Light', cls: 'c-light', pick: (r) => r.activeMinutes?.LIGHT },
            { name: 'Moderate', cls: 'c-warn', pattern: 'diagonal', pick: (r) => r.activeMinutes?.MODERATE },
            { name: 'Vigorous', cls: 'c-hr', pattern: 'dots', pick: (r) => r.activeMinutes?.VIGOROUS },
          ],
        }),
        barCard('Active zone minutes', metrics, {
          unit: 'min', emptyText: 'No active zone minutes in this range.',
          series: [{ name: 'Active zone minutes', cls: 'c-load', pick: (r) => r.azmTotal }],
        }),
      ]));
    },
  });
}());
