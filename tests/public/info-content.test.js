const { test } = require('node:test');
const assert = require('node:assert');
const content = require('../../public/info-content');

const KEYS = ['hrvStatus', 'recovery', 'sleep', 'sri', 'load', 'fitnessAge', 'wearTime', 'restingHr', 'steps',
  'socialJetlag', 'sleepSpread', 'sleepDebt', 'vitalsWatch',
  'longTerm', 'weekdays'];

test('every score has a complete entry', () => {
  assert.deepEqual(Object.keys(content.stats).sort(), [...KEYS].sort());
  for (const [key, entry] of Object.entries(content.stats)) {
    assert.ok(entry.title && entry.what && entry.inputs, key);
    assert.ok(['published measure', 'adapted from research', 'app estimate'].includes(entry.label), key);
    assert.ok(entry.how.length && entry.limits.length && Array.isArray(entry.refs), key);
  }
});

test('every reference number resolves, and no field is blank', () => {
  const numbers = content.references.map((r) => r.n);
  assert.equal(new Set(numbers).size, numbers.length);
  for (const entry of Object.values(content.stats)) {
    const inText = [...JSON.stringify(entry).matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
    for (const n of [...entry.refs, ...inText]) assert.ok(numbers.includes(n), `${entry.title} [${n}]`);
    for (const n of inText) assert.ok(entry.refs.includes(n), `${entry.title} lists [${n}]`);
  }
  const used = new Set(Object.values(content.stats).flatMap((e) => e.refs));
  for (const r of content.references) {
    assert.ok(used.has(r.n), `unused [${r.n}]`);
    for (const [field, value] of Object.entries(r)) assert.ok(value, `[${r.n}] ${field}`);
    if (r.url) assert.match(r.url, /^https:\/\//);
  }
});

test('links are the ones in the sources check', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '../../docs', f), 'utf8');
  const sources = read('research/2026-12-03-sources-check.md') + read('specs/2026-12-03-server-dashboard-features-design.md')
    + read('specs/2026-12-04-analytics-design.md');
  for (const r of content.references) if (r.url) assert.ok(sources.includes(r.url), r.url);
});

test('app choices are labelled and references are complete', () => {
  const { stats } = content;
  assert.match(stats.load.how.join(' '), /30 days \(app estimate\)/);
  assert.match(stats.fitnessAge.how.join(' '), /7 days \(app estimate\)/);
  assert.match(stats.sri.how.join(' '), /nap/);
  const ref = (n) => content.references.find((r) => r.n === n);
  assert.equal(ref(19).title, 'The Validity of the Session Rating of Perceived Exertion Method for Measuring Internal Training Load in Professional Classical Ballet Dancers');
  assert.doesNotMatch(ref(19).note, /shortened/);
  assert.match(ref(4).authors, /Häkkinen/);
});

test('sleep duration cites Watson, not the wrong paper', () => {
  const refs = content.stats.sleep.refs.map((n) => content.references.find((r) => r.n === n));
  assert.ok(refs.some((r) => r.url.includes('PMC4434546')));
  assert.ok(!JSON.stringify(content).includes('PMC8494094'));
});

test('load covers its trends, and heart rhythm data has a note', () => {
  assert.match(content.stats.load.how.join(' '), /7-day and 28-day/);
  assert.match(content.heartRhythm.join(' '), /not a diagnosis/i);
});

test('sleep timing entries carry the labels and references of the spec', () => {
  const entry = (key) => [content.stats[key].label, content.stats[key].refs];
  assert.deepEqual(entry('socialJetlag'), ['adapted from research', [23]]);
  assert.deepEqual(entry('sleepSpread'), ['adapted from research', [24]]);
  assert.deepEqual(entry('sleepDebt'), ['app estimate', [25]]);
  const note = (n) => content.references.find((r) => r.n === n).note;
  assert.match(note(23), /review/i);
  assert.match(note(24), /abstract only/i);
  assert.match(note(25), /abstract only/i);
});

test('social jetlag notes that one work day a week is too few', () => {
  assert.match(content.stats.socialJetlag.limits.join(' '), /at least 2 work days a week/);
});

test('the vitals watch entry carries its rules, limits and references', () => {
  const entry = content.stats.vitalsWatch;
  assert.deepEqual([entry.label, entry.refs], ['adapted from research', [26, 27, 28]]);
  assert.ok(entry.limits.some((l) => l.startsWith('In a related system only 4-10% of alerts were confirmed respiratory infections.')));
  const how = entry.how.join(' ');
  assert.ok(how.includes('Both were reported to change with illness [27]. In this app they never change the result.'));
  for (const rule of [/4 bpm/, /3 bpm/, /90 days/, /at least 7/, /30 days/, /at least 14/]) assert.match(how, rule);
});

test('the Trends entries say what is established and what is not', () => {
  const { longTerm, weekdays } = content.stats;
  assert.deepEqual([longTerm.label, longTerm.refs], ['app estimate', [29]]);
  assert.deepEqual([weekdays.label, weekdays.refs], ['app estimate', [30]]);
  const long = longTerm.limits.join(' ');
  assert.match(long, /established for steps only/);
  assert.match(long, /left out rather than counted as zero/);
  const week = weekdays.limits.join(' ');
  assert.match(week, /minimum of 4 .*this app's choice/);
  assert.match(week, /no research was checked/i);
  assert.match(week, /left out rather than counted as zero/);
  assert.match(content.references.find((r) => r.n === 30).note, /abstract only/i);
});

test('the Trends entries say naps are left out of time asleep and efficiency', () => {
  assert.match(content.stats.weekdays.how.join(' '), /Time asleep and sleep efficiency.*main sleeps only; naps are excluded/);
  assert.match(content.stats.longTerm.how.join(' '), /Time asleep.*main sleeps only; naps are excluded/);
});

test('sleep debt says that a nap-only date counts as a day with data', () => {
  const { stats } = require('../../public/info-content');
  assert.ok(stats.sleepDebt.limits.some((line) => /only a nap.*not recorded/.test(line)));
});
