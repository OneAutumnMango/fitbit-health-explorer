// Body: weight, BMI and body fat over time.
(function () {
  const { h } = UI;

  // Weighings are often days apart, so the line runs across the days without one.
  function trend(title, rows, pick, unit, cls) {
    const points = UI.calendarSeries(rows, pick);
    const latest = rows.at(-1);
    const card = UI.card(title, { sub: `Latest ${UI.fmtNum(pick(latest))} ${unit} on ${UI.fmtDateYear(latest.date)}` });
    card.append(UI.lineChart({
      title, unit, x: points.map((p) => p.date),
      series: [{ name: title, values: points.map((p) => p.value), cls, connect: true }],
    }));
    return card;
  }

  UI.registerTab('body', {
    load: (api, { days, date }) => UI.ok(api.getBody({ days, date })),
    render(root, { weight, height, bmi, bodyFat }, ctx) {
      if (!weight.length && !bodyFat.length) {
        root.append(ctx.date ? UI.noDataForDay(ctx.date) : UI.emptyState('No weight or body fat recorded in this range',
          'Weight you log in the Fitbit app or with a connected scale appears here, with BMI if your height is known. Recorded body fat appears here too.'
            + (height ? ` Height on record: ${UI.fmtNum(height)} cm.` : ''),
          { big: true, icon: '⚖' }));
        return;
      }
      root.append(h('div', { class: 'grid charts' }, [
        weight.length ? trend('Weight', weight, (r) => r.kg, 'kg', 'c-accent')
          : UI.emptyCard('Weight', 'No weight recorded in this range.'),
        bmi.length ? trend('BMI', bmi, (r) => r.value, 'kg/m²', 'c-sleep')
          : UI.emptyCard('BMI', weight.length ? 'Needs your height, as recorded in the Fitbit app.'
            : 'No weight recorded in this range.'),
        bodyFat.length ? trend('Body fat', bodyFat, (r) => r.pct, '%', 'c-hr')
          : UI.emptyCard('Body fat', 'No body fat recorded in this range.'),
        h('p', { class: 'wide chart-unit', text: height
          ? `BMI is weight divided by height squared, using your latest recorded height of ${UI.fmtNum(height)} cm. It says nothing about body composition.`
          : 'No height is recorded.' }),
      ]));
    },
  });
}());
