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
  // The select; clock times are in the weekday table only.
  const SELECT = ['steps', 'asleepMin', 'restingHr', 'hrv', 'azm', 'load', 'weight'];
  const WEEKDAY_ONLY = ['efficiency', 'sleepScore', 'recovery'];
  let selected = SELECT[0]; // kept across redraws

  const withUnit = (m, v) => (v == null || !m.unit ? m.text(v) : `${m.text(v)}${m.unit === '%' ? '' : ' '}${m.unit}`);

  // Whether the period holding `end` can still gain days: it is today's, and no
  // earlier date is picked. `length` cuts a date down to its period.
  const mondayOf = (date) => UI.shiftDate(date, -((new Date(date).getUTCDay() + 6) % 7));
  function isOpen(period, end, date) {
    const today = UI.localToday();
    if (date && date !== today) return false;
    return period === 'Week' ? mondayOf(end) === mondayOf(today) : end.slice(0, 7) === today.slice(0, 7);
  }

  const noAverage = (text) => UI.emptyState('No average yet', text);

  // Why no week or month can be charted, told by the last one.
  function shortPeriod(period, rows, m, { min, name }, open) {
    const last = rows.at(-1);
    const count = last.counts[m.key];
    const what = m.name.toLowerCase();
    return noAverage(open
      ? `This ${period.toLowerCase()} has ${count} of ${min} days with ${what}; needs ${min - count} more.`
      : `${name(last)} has only ${count} of ${min} days with ${what}.`);
  }

  function shortWeekday(rows, m, open) {
    const most = Math.max(0, ...rows.map((r) => r.counts[m.key]));
    return noAverage(`No weekday has ${WEEKDAY_MIN} values of ${m.name.toLowerCase()}. The most any one weekday has is ${most}`
      + (open ? `, so it needs ${WEEKDAY_MIN - most} more.` : '.'));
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

  function periodChart(period, rows, m, { min, key, label, row, axis, name }, open) {
    if (!m.trend) {
      return UI.emptyState('Not averaged here', `${period}ly averages are not computed for ${m.name.toLowerCase()}.`);
    }
    if (!rows.some((r) => r.values[m.key] != null)) return shortPeriod(period, rows, m, { min, name }, open);
    return bars({ title: `${period}ly average`, rows, m, x: rows.map((r) => r[key]), xAxis: { title: axis, label, row } });
  }

  const weekly = ({ weeks, end }, m, { date }) => [periodChart('Week', weeks, m, {
    min: WEEK_MIN, key: 'start', label: UI.fmtDate, row: UI.fmtDateYear, axis: 'Week starting',
    name: (r) => `The week of ${UI.fmtDateYear(r.start)}`,
  }, isOpen('Week', end, date))];

  function signed(m, difference) {
    if (difference == null) return '—';
    const size = m.text(Math.abs(difference));
    const sign = size === m.text(0) ? '' : difference > 0 ? '+' : '-';
    return sign + withUnit(m, Math.abs(difference));
  }

  function monthly({ months, monthChange, end }, m, { date }) {
    const open = isOpen('Month', end, date);
    const chart = periodChart('Month', months, m, {
      min: MONTH_MIN, key: 'month', label: monthText, row: monthText, axis: 'Month',
      name: (r) => monthText(r.month),
    }, open);
    if (!m.trend) return [chart];
    const change = monthChange[m.key];
    const missing = (count, more) => (more
      ? `needs ${plural(MONTH_MIN - count, 'more day')}` : `only ${count} of ${MONTH_MIN} days`);
    const month = (title, row, value, more) => UI.stat(`${title} (${monthText(row.month)})`, withUnit(m, value), null,
      value == null ? missing(row.counts[m.key], more) : null);
    return [UI.stats([
      month('This month', months.at(-1), change.current, open),
      month('Last month', months.at(-2), change.previous, false),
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

  function byWeekday(data, m, { date }) {
    const { weekdays } = data;
    const open = !date || date === UI.localToday(); // the 12 weeks still move on
    let chart;
    if (m.key === 'weight') chart = h('p', { class: 'sub', text: 'Weight is not compared by weekday.' });
    else if (!weekdays.some((r) => r.values[m.key] != null)) chart = shortWeekday(weekdays, m, open);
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
      // A picked date before all data still has an end, with nothing counted.
      const counted = [...data.weeks, ...data.months, ...data.weekdays]
        .some((r) => Object.values(r.counts).some((n) => n > 0));
      if (!counted) {
        root.append(ctx.date ? UI.noDataForDay(ctx.date) : UI.emptyState('No trends yet',
          `They appear after your tracker has synced. A week needs ${WEEK_MIN} days with a measure, a month ${MONTH_MIN} and a weekday ${WEEKDAY_MIN}.`,
          { big: true, icon: '↗' }));
        return;
      }
      const options = (keys) => keys.map((key) => h('option', { value: key, text: byKey.get(key).name }));
      const select = h('select', { id: 'trends-measure' },
        [...options(SELECT), h('optgroup', { label: 'By weekday only' }, options(WEEKDAY_ONLY))]);
      const cards = CARDS.map(({ title, info, sub, wide, body }) => {
        const card = UI.card(title, { sub, wide, extra: UI.infoButton(title, info, ctx.openInfo) });
        const box = h('div');
        card.append(box);
        return { card, draw: () => box.replaceChildren(...body(data, byKey.get(selected), ctx)) };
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
