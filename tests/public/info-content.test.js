const { test } = require('node:test');
const assert = require('node:assert');
const content = require('../../public/info-content');

const KEYS = ['hrvStatus', 'recovery', 'sleep', 'sri', 'load', 'fitnessAge', 'wearTime', 'restingHr', 'steps'];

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
  const sources = read('research/2026-12-03-sources-check.md') + read('specs/2026-12-03-server-dashboard-features-design.md');
  for (const r of content.references) if (r.url) assert.ok(sources.includes(r.url), r.url);
});

test('sleep duration cites Watson, not the wrong paper', () => {
  const refs = content.stats.sleep.refs.map((n) => content.references.find((r) => r.n === n));
  assert.ok(refs.some((r) => r.url.includes('PMC4434546')));
  assert.ok(!JSON.stringify(content).includes('PMC8494094'));
});
