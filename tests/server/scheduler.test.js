const { test, mock } = require('node:test');
const assert = require('node:assert');
const { createScheduler } = require('../../src/server/scheduler');

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('concurrent runNow calls share one run', async () => {
  let calls = 0, release;
  const s = createScheduler({ run: () => { calls++; return new Promise((r) => { release = r; }); } });
  const a = s.runNow();
  const b = s.runNow();
  await settle();
  assert.equal(s.status().running, true);
  release({ failed: ['steps'] });
  assert.deepEqual(await a, await b);
  assert.equal(calls, 1);
  assert.deepEqual(s.status(), { running: false, lastError: null, lastFailed: ['steps'] });
});

test('a failed run is recorded and the next call runs again', async () => {
  let calls = 0;
  const s = createScheduler({ run: async () => { if (++calls === 1) throw new Error('nope'); } });
  await s.runNow();
  assert.equal(s.status().lastError, 'nope');
  await s.runNow();
  assert.equal(calls, 2);
  assert.equal(s.status().lastError, null);
});

test('start runs immediately and on each interval; stop ends it', async (t) => {
  mock.timers.enable({ apis: ['setInterval'] });
  t.after(() => mock.timers.reset());
  let calls = 0;
  const s = createScheduler({ run: async () => { calls++; }, intervalMs: 1000 });
  s.start();
  await settle();
  assert.equal(calls, 1);
  mock.timers.tick(1000);
  await settle();
  assert.equal(calls, 2);
  s.stop();
  mock.timers.tick(5000);
  await settle();
  assert.equal(calls, 2);
});
