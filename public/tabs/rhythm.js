// Heart rhythm: ECG recordings and irregular rhythm notifications, exactly as
// the device reported them. Nothing here interprets them.
(function () {
  const { h, svg } = UI;
  const PX_PER_SECOND = 100;
  const HEIGHT = 240, TOP = 8, BOTTOM = 36;
  let selected = null; // the ECG shown, kept across redraws
  const waveRequest = UI.latestOnly();

  const when = (iso) => `${UI.fmtDateYear(iso)}, ${UI.fmtClock(iso)}`;
  const resultText = (result) => (result ? UI.titleCase(result) : 'No result reported');
  const bpm = (v) => (v == null ? '—' : `${v} bpm`);

  // The waveform in mV, scrolled sideways, with the voltage axis held in place.
  function waveform(ecg) {
    const values = UI.millivolts(ecg.waveform, ecg.scaling);
    if (!values?.length) {
      return UI.emptyState('No waveform to draw', ecg.waveform.length
        ? 'The device reported no scaling factor, so the voltage is unknown.' : 'The recording has no samples.');
    }
    const hz = Number(ecg.samplingHz) > 0 ? Number(ecg.samplingHz) : null;
    const length = hz ? values.length / hz : values.length; // seconds, else samples
    const width = Math.round(hz ? length * PX_PER_SECOND : length / 2);
    let low = Infinity, high = -Infinity;
    for (const v of values) { low = Math.min(low, v); high = Math.max(high, v); }
    const ticks = UI.niceTicks(low, high, 4);
    const labels = UI.tickLabels(ticks);
    const y = (v) => TOP + (1 - (v - ticks[0]) / (ticks.at(-1) - ticks[0])) * (HEIGHT - TOP - BOTTOM);
    const x = (i) => (i / values.length) * width;

    const axis = svg('svg', { width: 40, height: HEIGHT, 'aria-hidden': 'true' }, [
      ...ticks.map((t, n) => svg('text', { x: 36, y: y(t) + 3.5, 'text-anchor': 'end', class: 'chart-label', text: labels[n] })),
      svg('text', { x: 36, y: HEIGHT - 6, 'text-anchor': 'end', class: 'chart-label', text: 'mV' }),
    ]);
    const every = hz ? 1 : 500;
    const marks = [];
    for (let t = 0; t <= length; t += every) {
      const at = (t / length) * width;
      marks.push(
        svg('line', { x1: at, x2: at, y1: TOP, y2: HEIGHT - BOTTOM, class: 'chart-grid' }),
        svg('text', { x: at, y: HEIGHT - 20, 'text-anchor': t ? 'middle' : 'start', class: 'chart-label', text: String(t) }),
      );
    }
    const plot = svg('svg', {
      width: width + 12, height: HEIGHT, role: 'img',
      'aria-label': `ECG waveform of ${when(ecg.start)}, ${UI.fmtNum(length)} ${hz ? 'seconds' : 'samples'}, from ${low.toFixed(2)} to ${high.toFixed(2)} mV`,
    }, [
      ...ticks.map((t) => svg('line', { x1: 0, x2: width, y1: y(t), y2: y(t), class: 'chart-grid' })),
      ...marks,
      svg('path', { class: 'wave-line', d: values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('') }),
      svg('text', { x: 0, y: HEIGHT - 6, class: 'chart-label', text: hz ? 'Seconds' : 'Sample number' }),
    ]);
    return h('div', { class: 'wave' }, [
      axis,
      h('div', { class: 'scroll-chart table-wrap', tabindex: '0', role: 'region', 'aria-label': 'ECG waveform, scrolls sideways' }, [plot]),
    ]);
  }

  function drawRecording(box, ecg) {
    box.replaceChildren(
      UI.stats([
        UI.stat('Device result', resultText(ecg.result)),
        UI.stat('Average heart rate', bpm(ecg.avgHr)),
        UI.stat('Recorded', when(ecg.start), null, ecg.seconds != null ? `${UI.fmtNum(ecg.seconds)} seconds` : null),
      ]),
      waveform(ecg),
    );
  }

  // `loaded` is { id, reply } for the waveform read with the list.
  function ecgCards(list, loaded, ctx) {
    if (!list.length) {
      return [UI.emptyCard('ECG recordings',
        'ECGs you take with a compatible device appear here. The ECG permission must be granted when connecting.', { wide: true })];
    }
    const detail = UI.card('Recording', { wide: true });
    const box = h('div');
    const error = h('p', { class: 'err', role: 'alert' });
    detail.append(box, error);
    const draw = (res) => {
      error.textContent = res.success === false ? res.message : '';
      if (res.success === false) box.replaceChildren();
      else drawRecording(box, res.data);
    };
    // A later choice than the one this redraw was loaded for wins.
    const current = list.some((e) => e.id === selected) ? selected : loaded?.id;
    async function choose(id) {
      const newest = waveRequest();
      selected = id;
      buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(list[i].id === id)));
      const res = await ctx.api.getEcg({ id });
      if (newest()) draw(res); // else a later choice overtook this one
    }

    const buttons = list.map((ecg, i) => {
      const button = h('button', { type: 'button', id: `ecg-${i}`, 'aria-pressed': String(ecg.id === current) }, [
        h('strong', { text: resultText(ecg.result) }), h('span', { text: when(ecg.start) }), h('span', { text: bpm(ecg.avgHr) }),
      ]);
      button.addEventListener('click', () => choose(ecg.id));
      return button;
    });
    const records = UI.card('ECG recordings', { wide: true, sub: `${list.length}, newest first. Choose one to see it.` });
    records.append(h('ul', { class: 'record-list' }, buttons.map((b) => h('li', {}, [b]))));
    if (loaded && current === loaded.id) draw(loaded.reply);
    else if (current) choose(current);
    return [records, detail];
  }

  function irnCard(list) {
    const title = 'Irregular rhythm notifications';
    if (!list.length) return UI.emptyCard(title, 'None are stored.', { wide: true });
    const card = UI.card(title, { wide: true });
    card.append(UI.table(
      ['Started', 'Ended', 'Analysis windows', 'Marked positive by the device'],
      list.map((n) => [when(n.start), n.end ? when(n.end) : '—', String(n.windows?.length || 0),
        String((n.windows || []).filter((w) => w.positive).length)]),
      title,
    ));
    return card;
  }

  UI.registerTab('rhythm', {
    async load(api) {
      const data = await UI.ok(api.getHeartRhythm());
      const id = data.ecg.find((e) => e.id === selected)?.id ?? data.ecg[0]?.id;
      // A failed waveform is shown in its card; the rest stays.
      return { ...data, shown: id ? { id, reply: await api.getEcg({ id }) } : null };
    },
    render(root, { ecg, irn, shown }, ctx) {
      root.append(h('div', { class: 'alert', role: 'note' }, [
        h('p', {}, ['Shown exactly as your device reported it. This is not a diagnosis, and the app does not analyse the waveform. Talk to a doctor if you are concerned. ',
          h('a', { href: '#info/heart-rhythm', text: 'About this data' })]),
      ]));
      if (!ecg.length && !irn.length) {
        root.append(UI.emptyState('No heart rhythm data',
          'ECG recordings and irregular rhythm notifications appear here if your device makes them and you granted those permissions when connecting.',
          { big: true, icon: '♡' }));
        return;
      }
      root.append(h('div', { class: 'grid charts' }, [...ecgCards(ecg, shown, ctx), irnCard(irn)]));
    },
  });
}());
