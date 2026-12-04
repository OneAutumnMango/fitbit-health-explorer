// Trends: weekly and monthly averages, and averages by day of the week. They
// describe what was recorded; nothing here ranks days or advises.
(() => {
  const { h } = UI;
  const WEEK_MIN = 3, MONTH_MIN = 5, WEEKDAY_MIN = 4;
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const plural = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
  const whole = (v) => (v == null ? '—' : Math.round(v).toLocaleString());
  // Minutes after midnight; an average just under midnight rounds to 00:00.
  const clockText = (min) => (min == null ? '—'
    : new Date(2000, 0, 1, 0, Math.round(min)).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }));
  const monthText = (month) => new Date(`${month}-01T00:00:00`)
    .toLocaleDateString(undefined, { month: 'short', year: 'numeric' });

  // In the order of the weekday table. `trend` marks the measures with weekly and
  // monthly averages. `chart` is the unit of the bars; without it there are none.
  const MEASURES = [
    { key: 'asleepMin', name: 'Time asleep', trend: true, text: UI.fmtDuration, chart: 'hours', scale: 60 },
    { key: 'bedtime', name: 'Bedtime', text: clockText },
    { key: 'wake', name: 'Wake time', text: clockText },
    { key: 'efficiency', name: 'Sleep efficiency', unit: '%', text: UI.fmtNum, chart: '%' },
    { key: 'sleepScore', name: 'Sleep score', text: whole, chart: '0–100' },
    { key: 'recovery', name: 'Recovery', text: whole, chart: '1–99' },
    { key: 'restingHr', name: 'Resting HR', unit: 'bpm', trend: true, text: UI.fmtNum, chart: 'bpm' },
    { key: 'hrv', name: 'HRV', unit: 'ms', trend: true, text: UI.fmtNum, chart: 'ms' },
    { key: 'load', name: 'Load', trend: true, text: UI.fmtNum, chart: '0–21' },
    { key: 'steps', name: 'Steps', trend: true, text: whole, chart: '' },
    { key: 'azm', name: 'Active zone minutes', unit: 'min', trend: true, text: whole, chart: 'minutes' },
    { key: 'weight', name: 'Weight', unit: 'kg', trend: true, text: UI.fmtNum, chart: 'kg' },
  ];
  const byKey = new Map(MEASURES.map((m) => [m.key, m]));
  // The select lists the measures with trends first.
  const SELECT_ORDER = ['steps', 'asleepMin', 'restingHr', 'hrv', 'azm', 'load', 'weight',
    'bedtime', 'wake', 'efficiency', 'sleepScore', 'recovery'];
  let selected = SELECT_ORDER[0]; // kept across redraws

  const withUnit = (m, v) => (v == null || !m.unit ? m.text(v) : `${m.text(v)}${m.unit === '%' ? '' : ' '}${m.unit}`);

  // Why nothing can be charted: `rows` are periods that all have a gap.
  function shortOf(what, noun, min, rows, m) {
    const most = Math.max(0, ...rows.map((r) => r.counts[m.key]));
    return UI.emptyState('No average yet',
      `${what} needs ${min} ${noun} with ${m.name.toLowerCase()}; the fullest has ${most}, so it needs ${min - most} more.`);
  }

  function bars({ title, rows, m, x, xAxis }) {
    const scale = m.scale || 1;
    return UI.barChart({
      title: `${title}: ${m.name.toLowerCase()}`, unit: m.chart, x, xAxis,
      series: [{
        name: m.name, cls: 'c-accent',
        values: rows.map((r) => (r.values[m.key] == null ? null : r.values[m.key] / scale)),
      }],
      valueFormat: (v) => m.text(v == null ? null : v * scale),
    });
  }

  function periodChart(period, rows, m, { min, key, label, row, axis }) {
    if (!m.trend) {
      return UI.emptyState('Not averaged here', `${period}ly averages are not computed for ${m.name.toLowerCase()}.`);
    }
    if (!rows.some((r) => r.values[m.key] != null)) return shortOf(`A ${period.toLowerCase()}`, 'days', min, rows, m);
    return bars({ title: `${period}ly average`, rows, m, x: rows.map((r) => r[key]), xAxis: { title: axis, label, row } });
  }

  const weekly = ({ weeks }, m) => [periodChart('Week', weeks, m, {
    min: WEEK_MIN, key: 'start', label: UI.fmtDate, row: UI.fmtDateYear, axis: 'Week starting',
  })];

  function signed(m, difference) {
    if (difference == null) return '—';
    const size = m.text(Math.abs(difference));
    const sign = size === m.text(0) ? '' : difference > 0 ? '+' : '-';
    return sign + withUnit(m, Math.abs(difference));
  }

  function monthly({ months, monthChange }, m) {
    const chart = periodChart('Month', months, m, {
      min: MONTH_MIN, key: 'month', label: monthText, row: monthText, axis: 'Month',
    });
    if (!m.trend) return [chart];
    const change = monthChange[m.key];
    const month = (title, row, value) => UI.stat(`${title} (${monthText(row.month)})`, withUnit(m, value), null,
      value == null ? `needs ${plural(MONTH_MIN - row.counts[m.key], 'more day')}` : null);
    return [UI.stats([
      month('This month', months.at(-1), change.current),
      month('Last month', months.at(-2), change.previous),
      UI.stat('Difference', signed(m, change.difference)),
    ]), chart];
  }

  function weekdayTable({ weekdays, workDays }) {
    const columns = MEASURES.filter((m) => m.key !== 'weight');
    const cell = (row, m) => {
      const value = row.values[m.key];
      if (value != null) return m.text(value);
      return row.counts[m.key] < WEEKDAY_MIN ? `${row.counts[m.key]} of ${WEEKDAY_MIN}` : '—';
    };
    const table = UI.table(
      ['Day', ...columns.map((m) => (m.unit ? `${m.name} (${m.unit})` : m.name))],
      weekdays.map((row) => [
        DAY_NAMES[row.weekday] + (workDays.includes(row.weekday) ? ' · work day' : ''),
        ...columns.map((m) => cell(row, m)),
      ]),
      'Averages by day of the week',
    );
    table.className += ' weekday-table';
    return table;
  }

  function byWeekday(data, m) {
    const { weekdays } = data;
    let chart;
    if (m.key === 'weight') chart = h('p', { class: 'sub', text: 'Weight is not compared by weekday.' });
    else if (m.chart === undefined) chart = h('p', { class: 'sub', text: `${m.name} is a clock time, so it is shown in the table only.` });
    else if (!weekdays.some((r) => r.values[m.key] != null)) chart = shortOf('A weekday', 'values', WEEKDAY_MIN, weekdays, m);
    else {
      chart = bars({
        title: 'Weekday average', rows: weekdays, m, x: weekdays.map((r) => r.weekday),
        xAxis: { title: 'Day of the week', every: true, label: (d) => DAY_NAMES[d].slice(0, 3), row: (d) => DAY_NAMES[d] },
      });
    }
    return [chart, weekdayTable(data)];
  }

  const CARDS = [
    { title: 'Weekly averages', info: 'longTerm', body: weekly,
      sub: `Last 26 weeks, Monday to Sunday. A week needs ${WEEK_MIN} days, else it is a gap.` },
    { title: 'Monthly averages', info: 'longTerm', body: monthly,
      sub: `Last 12 months. A month needs ${MONTH_MIN} days, else it is a gap.` },
    { title: 'By day of the week', info: 'weekdays', body: byWeekday, wide: true,
      sub: `Last 12 weeks. Nights count on the day you wake up. A weekday needs ${WEEKDAY_MIN} values.` },
  ];

  UI.registerTab('trends', {
    load: (api, { date }) => UI.ok(api.getLongTerm({ date })),
    render(root, data, ctx) {
      if (!data.end) {
        root.append(ctx.date ? UI.noDataForDay(ctx.date) : UI.emptyState('No trends yet',
          `They appear after your tracker has synced. A week needs ${WEEK_MIN} days with a measure, a month ${MONTH_MIN} and a weekday ${WEEKDAY_MIN}.`,
          { big: true, icon: '↗' }));
        return;
      }
      const select = h('select', { id: 'trends-measure' },
        SELECT_ORDER.map((key) => h('option', { value: key, text: byKey.get(key).name })));
      const cards = CARDS.map(({ title, info, sub, wide, body }) => {
        const card = UI.card(title, { sub, wide, extra: UI.infoButton(title, info, ctx.openInfo) });
        const box = h('div');
        card.append(box);
        return { card, draw: () => box.replaceChildren(...body(data, byKey.get(selected))) };
      });
      const draw = () => { for (const card of cards) card.draw(); };
      select.value = selected;
      select.addEventListener('change', () => { selected = select.value; draw(); });
      draw();
      root.append(
        h('p', { class: 'sub trends-note', text: `Everything ends on ${UI.fmtDateYear(data.end)}. The header's time range does not apply here. `
          + 'The current week and month may be partial, as are those of an earlier date you pick.' }),
        h('label', { class: 'field trends-field' }, ['Measure', select]),
        h('div', { class: 'grid charts' }, cards.map((c) => c.card)),
      );
    },
  });
})();
