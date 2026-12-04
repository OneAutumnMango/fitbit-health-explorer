const { test } = require('node:test');
const assert = require('node:assert');
const { place } = require('../../public/tooltip');

const box = (left, top, width = 24, height = 24) => ({ left, top, width, height, bottom: top + height });
const view = { width: 400 };

test('sits centred above its target', () => {
  assert.deepEqual(place(box(188, 200), { width: 100, height: 40 }, view), { left: 150, top: 152, below: false });
});

test('goes below when there is no room above', () => {
  assert.deepEqual(place(box(188, 10), { width: 100, height: 40 }, view), { left: 150, top: 42, below: true });
});

test('stays inside the page at either side', () => {
  assert.equal(place(box(0, 200), { width: 100, height: 40 }, view).left, 8);
  assert.equal(place(box(376, 200), { width: 100, height: 40 }, view).left, 292);
});
