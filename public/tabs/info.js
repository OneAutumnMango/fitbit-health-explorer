// Info: how every stat is calculated, its limits and sources. The text is in
// info-content.js, so the page needs nothing from Google.
(function () {
  const { h } = UI;

  // Text with each [n] linking to its reference.
  const cited = (text) => text.split(/(\[\d+\])/).map((part) => {
    const n = /^\[(\d+)\]$/.exec(part)?.[1];
    return n ? h('a', { href: `#info/ref-${n}`, text: part, 'aria-label': `Reference ${n}` }) : part;
  });
  const list = (lines) => h('ul', {}, lines.map((line) => h('li', {}, cited(line))));
  const rows = (pairs) => h('ul', {}, pairs.map(([label, value]) => h('li', { text: `${label}: ${value}` })));

  // A section that an address '#info/<id>' can jump to.
  const section = (id, title, children) => h('section', {
    class: 'card info-entry', id: `info-${id}`, tabindex: '-1', 'aria-labelledby': `info-${id}-title`,
  }, [h('h3', { id: `info-${id}-title`, text: title }), ...children]);

  function entry(key, info, { settings, age, detail }, ctx) {
    const current = settings ? UI.settingRows(key, settings, age) : [];
    const latest = UI.inputRows(key, detail[key]);
    let change = null;
    if (current.length) {
      change = h('button', { type: 'button', id: `info-settings-${key}`, class: 'gauge-action', text: 'Change settings' });
      change.addEventListener('click', ctx.openSettings);
    }
    return section(key, info.title, [
      h('span', { class: 'badge', text: info.label }),
      h('h4', { text: 'What it means' }), h('p', {}, cited(info.what)),
      h('h4', { text: 'How it’s calculated' }), list(info.how),
      h('h4', { text: 'Inputs' }), h('p', { text: info.inputs }),
      current.length > 0 && h('h4', { text: 'Your current settings' }), current.length > 0 && rows(current), change,
      latest.length > 0 && h('h4', { text: 'Inputs for the latest scored day' }), latest.length > 0 && rows(latest),
      h('h4', { text: 'Limits' }), list(info.limits),
      info.refs.length > 0 && h('h4', { text: 'References' }),
      info.refs.length > 0 && h('p', {}, cited(info.refs.map((n) => `[${n}]`).join(' '))),
    ]);
  }

  function reference(r) {
    const text = [r.authors, r.title, r.journal, r.year].filter(Boolean).join('. ');
    return h('li', { id: `info-ref-${r.n}`, tabindex: '-1' }, [
      `[${r.n}] ${text}${text ? '. ' : ''}${r.note ? r.note + ' ' : ''}`,
      r.url && h('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer', text: r.url }),
    ]);
  }

  // The sub-tabs: one section is on screen at a time, kept across redraws.
  let cards = []; // { key, link, node }
  let nav = null;
  let selected = null;
  function select(key) {
    selected = key;
    for (const card of cards) {
      card.node.hidden = card.key !== key;
      if (card.key === key) card.link.setAttribute('aria-current', 'true');
      else card.link.removeAttribute('aria-current');
    }
  }

  UI.registerTab('info', {
    offline: true,
    // Show the card that '#info/<id>' is in. Returns what to scroll into view
    // in place of the card, so that the sub-tabs stay on screen.
    reveal(id) {
      const reference = id.startsWith('ref-');
      const key = reference ? 'references' : id;
      if (!cards.some((card) => card.key === key)) return null;
      select(key);
      return reference ? null : nav;
    },
    // The settings and latest inputs are extras: the page stands without them.
    async load(api) {
      const [settings, insights] = await Promise.all([api.getSettings(), api.getCachedInsights({ days: 1 })]);
      const data = insights.success ? insights.data : null;
      return {
        settings: settings.success === false ? null : settings,
        age: Number(data?.dashboard?.profile.age) || null,
        detail: data?.scores.today?.detail || {},
      };
    },
    render(root, data, ctx) {
      const { stats, references, heartRhythm } = window.INFO_CONTENT;
      const titles = [...Object.entries(stats).map(([key, info]) => [key, info.title]),
        ['heart-rhythm', 'Heart rhythm data'], ['references', 'References']];
      const sections = [
        ...Object.entries(stats).map(([key, info]) => entry(key, info, data, ctx)),
        section('heart-rhythm', 'Heart rhythm data', [list(heartRhythm)]),
        section('references', 'References', [h('ol', { class: 'references' }, references.map(reference))]),
      ];
      cards = titles.map(([key, title], i) => ({
        key, link: h('a', { href: `#info/${key}`, text: title }), node: sections[i],
      }));
      nav = h('ul', { class: 'info-toc', 'aria-label': 'Info topics' }, cards.map((card) => h('li', {}, [card.link])));
      select(cards.some((card) => card.key === selected) ? selected : cards[0].key);
      root.append(
        h('p', { class: 'chart-unit', text: 'These are wellness estimates, not medical advice. A missing input gives no score.' }),
        nav,
        h('div', {}, sections),
      );
    },
  });
}());
