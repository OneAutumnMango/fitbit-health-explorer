// Day: one local day's heart rate, steps and wear time.
(function () {
  const { h, svg } = UI;
  const GAP = 5 * 60000; // no line across longer gaps, as for wear time
  let chosen = null; // the picked date; null follows the latest
  let newest = null; // the latest date with data, as last read

  const validDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= '1970' && v < '3000';

  function picker(date, latest, ctx) {
    const pick = (next) => {
      if (!validDate(next)) return;
      chosen = next === latest ? null : next;
      ctx.redraw();
    };
    const input = h('input', { type: 'date', id: 'day-date', value: date, min: '1970-01-01', max: '2999-12-31', 'aria-label': 'Date' });
    // On leaving the field or Enter, so that typing a date is not cut short.
    input.addEventListener('change', () => { if (document.activeElement !== input) pick(input.value); });
    input.addEventListener('blur', () => { if (input.value !== date) pick(input.value); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(input.value); });
    // Counted from the date picked last, which may not be drawn yet.
    const button = (id, text, label, step) => {
      const el = h('button', { type: 'button', id, text, 'aria-label': label });
      el.addEventListener('click', () => pick(UI.shiftDate(chosen || latest || date, step)));
      return el;
    };
    const show = h('button', { type: 'button', id: 'day-show', text: 'Show' });
    show.addEventListener('click', () => pick(input.value));
    return h('div', { class: 'day-picker' }, [
      button('day-previous', '← Previous', 'Previous day', -1),
      input, show,
      button('day-next', 'Next →', 'Next day', 1),
    ]);
  }

  function wearCard(day, ctx) {
    const card = UI.card('Wear time', { wide: true, extra: UI.infoButton('Wear time', 'wearTime', ctx.openInfo) });
    const start = Date.parse(day.start), end = Date.parse(day.end);
    const clock = (t) => UI.fmtClock(t, day.timeZone);
    card.append(
      UI.stats([UI.stat('Worn', UI.fmtDuration(day.wearMinutes), null, `of ${UI.fmtDuration((end - start) / 60000)}`)]),
      UI.responsive((width) => {
        const x = (t) => ((Date.parse(t) - start) / (end - start)) * width;
        const root = svg('svg', { width, height: 34, role: 'img', 'aria-label': `Tracker worn ${UI.fmtDuration(day.wearMinutes)}. The times are listed below.` }, [
          svg('rect', { x: 0, y: 0, width, height: 16, class: 'reg-row' }),
          ...day.wear.map((s) => svg('rect', { x: x(s.from), y: 0, width: Math.max(1, x(s.to) - x(s.from)), height: 16, class: 'worn' }, [
            svg('title', { text: `Worn ${clock(s.from)} – ${clock(s.to)}` })])),
          svg('text', { x: 0, y: 30, class: 'chart-label', text: clock(start) }),
          svg('text', { x: width / 2, y: 30, 'text-anchor': 'middle', class: 'chart-label', text: clock(start + (end - start) / 2) }),
          svg('text', { x: width, y: 30, 'text-anchor': 'end', class: 'chart-label', text: clock(end) }),
        ]);
        return root;
      }),
      UI.dataTable(['Worn from', 'To'], () => day.wear.map((s) => [clock(s.from), clock(s.to)]), 'Times the tracker was worn'),
    );
    return card;
  }

  function cards(day, ctx) {
    const clock = (t) => UI.fmtClock(t, day.timeZone);
    const domain = [Date.parse(day.start), Date.parse(day.end)];

    const heart = UI.card('Heart rate', { wide: true });
    heart.append(UI.lineChart({
      title: 'Heart rate by minute', unit: 'bpm', time: true, domain, maxGap: GAP, timeZone: day.timeZone, height: 250,
      x: day.hr.map((r) => Date.parse(r.minute)),
      series: [{ name: 'Average', values: day.hr.map((r) => r.avg), cls: 'c-hr' }],
    }));

    // Every bin between the lowest and highest, so the axis has no jumps.
    const counts = new Map(day.histogram.map((b) => [b.bpm, b.minutes]));
    const bins = [];
    for (let bpm = day.histogram[0]?.bpm; bpm <= day.histogram.at(-1)?.bpm; bpm += 5) bins.push(bpm);
    const histogram = UI.card('Heart rate distribution');
    histogram.append(UI.barChart({
      title: 'Time at each heart rate', unit: 'minutes', x: bins,
      xAxis: { title: 'bpm', label: String, row: (bpm) => `${bpm}–${bpm + 4}` },
      series: [{ name: 'Minutes', cls: 'c-hr', values: bins.map((bpm) => counts.get(bpm) || 0) }],
    }));

    const hours = UI.hourBins(day.steps, day.start, day.end);
    const total = day.steps.reduce((sum, s) => sum + s.steps, 0);
    const steps = UI.card('Steps', { sub: day.steps.length ? `${total.toLocaleString()} steps in the samples of this day` : null });
    steps.append(UI.barChart({
      title: 'Steps per hour', unit: 'steps', x: hours.map((b) => b.at), xAxis: { title: 'Time', label: clock, row: clock },
      series: [{ name: 'Steps', cls: 'c-load', values: hours.map((b) => b.steps) }],
    }));
    return [heart, histogram, steps, wearCard(day, ctx)];
  }

  const today = () => new Date().toLocaleDateString('en-CA');

  UI.registerTab('day', {
    key: () => chosen || '',
    // The picker, so that another date can be chosen after a failed load.
    fallback: (ctx) => picker(chosen || newest || today(), newest, ctx),
    async load(api) {
      const trends = await UI.ok(api.getTrends({ days: 1 }));
      const latest = trends.range.end || today();
      newest = latest;
      return { latest, day: await UI.ok(api.getDay({ date: chosen || latest })) };
    },
    render(root, { latest, day }, ctx) {
      root.append(picker(day.date, latest, ctx),
        h('p', { class: 'chart-unit', role: 'status', text: `${UI.fmtDateYear(day.date)} · times in ${day.timeZone}` }));
      if (!day.hr.length && !day.steps.length) {
        root.append(UI.emptyState('Nothing recorded on this day',
          'There are no heart rate or step samples. Pick another date; older days may still be on their way from the history fetch.',
          { big: true, icon: '○' }));
        return;
      }
      root.append(h('div', { class: 'grid charts' }, cards(day, ctx)));
    },
  });
}());
