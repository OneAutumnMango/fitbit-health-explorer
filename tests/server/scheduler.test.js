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
  assert.deepEqual(s.status(), {
    running: false, lastError: null, lastFailed: ['steps'], backfilling: false, backfillError: null,
  });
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

// A step function whose calls are resolved by hand.
function manual(log, name) {
  const pending = [];
  const fn = () => { log.push(name); return new Promise((resolve, reject) => pending.push({ resolve, reject })); };
  return { fn, pending };
}
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

test('after a run, steps repeat while work remains; runNow does not wait for them', async () => {
  let steps = 0;
  const s = createScheduler({ run: async () => 'synced', step: async () => ({ remaining: ++steps < 3 }), stepDelayMs: 1 });
  assert.equal(await s.runNow(), 'synced');
  assert.ok(steps < 3);
  await wait(30);
  assert.equal(steps, 3);
  assert.equal(s.status().backfilling, false);
});

test('a run waits for the step in progress and goes before the next', async () => {
  const log = [];
  const run = manual(log, 'run');
  const step = manual(log, 'step');
  const s = createScheduler({ run: run.fn, step: step.fn, stepDelayMs: 1 });
  s.runNow();
  await settle();
  run.pending[0].resolve();
  await wait();
  assert.deepEqual(log, ['run', 'step']);
  assert.equal(s.status().backfilling, true);
  s.runNow();
  await wait();
  assert.deepEqual(log, ['run', 'step']);
  step.pending[0].resolve({ remaining: true });
  await wait();
  assert.deepEqual(log, ['run', 'step', 'run']);
  run.pending[1].resolve();
  await wait();
  assert.deepEqual(log, ['run', 'step', 'run', 'step']);
  s.stop();
});

test('a run during the delay goes first, and no step overlaps it', async () => {
  const log = [];
  const run = manual(log, 'run');
  const s = createScheduler({ run: run.fn, step: async () => { log.push('step'); return { remaining: true }; }, stepDelayMs: 20 });
  s.runNow();
  await settle();
  run.pending[0].resolve();
  await wait(1);
  s.runNow();
  await wait(60);
  assert.deepEqual(log, ['run', 'step', 'run']);
  run.pending[1].resolve();
  await wait(1);
  assert.deepEqual(log, ['run', 'step', 'run', 'step']);
  s.stop();
});

test('a throwing step pauses backfill until after the next run', async () => {
  let steps = 0;
  const s = createScheduler({
    run: async () => {},
    step: async () => { if (++steps === 1) throw new Error('rate limited'); return { remaining: false }; },
    stepDelayMs: 1,
  });
  await s.runNow();
  await wait(20);
  assert.equal(steps, 1);
  assert.equal(s.status().backfillError, 'rate limited');
  assert.equal(s.status().backfilling, false);
  await s.runNow();
  await wait(20);
  assert.equal(steps, 2);
  assert.equal(s.status().backfillError, null);
});

test('stop ends the loop', async () => {
  let steps = 0;
  const s = createScheduler({ run: async () => {}, step: async () => { steps++; return { remaining: true }; }, stepDelayMs: 5 });
  await s.runNow();
  await wait(2);
  s.stop();
  const seen = steps;
  await wait(30);
  assert.equal(steps, seen);
  assert.equal(s.status().backfilling, false);
});

test('a step with nothing to do keeps the last backfill error', async () => {
  const results = [new Error('boom'), { remaining: false, idle: true }, { remaining: false }];
  const s = createScheduler({
    run: async () => {},
    step: async () => { const next = results.shift(); if (next instanceof Error) throw next; return next; },
  });
  await s.runNow(); await wait();
  assert.equal(s.status().backfillError, 'boom');
  await s.runNow(); await wait();
  assert.equal(s.status().backfillError, 'boom');
  await s.runNow(); await wait();
  assert.equal(s.status().backfillError, null);
});
