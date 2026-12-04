const { test } = require('node:test');
const assert = require('node:assert');
const { nextRun, createBackupSchedule } = require('../../src/server/backup-schedule');

const next = (now, time, zone) => new Date(nextRun(Date.parse(now), time, zone)).toISOString();

test('the next run is the next such wall-clock time in the zone', () => {
  assert.equal(next('2026-06-24T01:00:00Z', '03:00', 'UTC'), '2026-06-24T03:00:00.000Z');
  assert.equal(next('2026-06-24T03:00:00Z', '03:00', 'UTC'), '2026-06-25T03:00:00.000Z');
  assert.equal(next('2026-06-24T03:00:00Z', '03:00', 'Europe/Dublin'), '2026-06-25T02:00:00.000Z');
  assert.equal(next('2026-06-24T00:00:00Z', '03:00', 'Asia/Kolkata'), '2026-06-24T21:30:00.000Z');
  assert.equal(next('2026-12-31T23:59:00Z', '00:00', 'UTC'), '2027-01-01T00:00:00.000Z');
  assert.equal(next('2026-06-24T00:00:00Z', '03:00', 'Pacific/Kiritimati'), '2026-06-24T13:00:00.000Z');
});
test('a skipped time runs just after the gap; a repeated one only once', () => {
  // Dublin: 29 March 01:00 -> 02:00; 25 October 02:00 -> 01:00.
  assert.equal(next('2026-03-29T00:00:00Z', '01:30', 'Europe/Dublin'), '2026-03-29T01:00:00.000Z');
  assert.equal(next('2026-10-24T12:00:00Z', '01:30', 'Europe/Dublin'), '2026-10-25T00:30:00.000Z');
  assert.equal(next('2026-10-25T00:30:00Z', '01:30', 'Europe/Dublin'), '2026-10-26T01:30:00.000Z');
});

// A schedule on a hand-driven clock. `runs` holds the times of the attempts.
function setup(t, { start = '2026-06-24T12:00:00Z', newest = null, fail = 0, data = true } = {}) {
  const state = { now: Date.parse(start), newest, fail, data, zone: 'UTC', timer: null, errors: [], listFails: 0 };
  const runs = [];
  const backups = {
    hasData: () => state.data,
    list: () => {
      if (state.listFails-- > 0) throw new Error('unreadable');
      return state.newest ? [{ time: Date.parse(state.newest) }] : [];
    },
    create: async () => {
      runs.push(new Date(state.now).toISOString().slice(0, 16));
      if (state.fail-- > 0) throw new Error('disk full');
      state.newest = new Date(state.now).toISOString();
    },
    report: (e) => state.errors.push(e.message),
  };
  const schedule = createBackupSchedule({
    backups, time: '03:00', timeZone: () => state.zone, now: () => state.now,
    setTimer: (fn, ms) => (state.timer = { fn, ms }), clearTimer: () => { state.timer = null; },
  });
  t.after(() => schedule.stop());
  const settle = () => new Promise((r) => setImmediate(r));
  // Fire timers as the clock reaches them, up to `until`.
  const advance = async (until) => {
    const end = Date.parse(until);
    await settle();
    while (state.timer && state.now + state.timer.ms <= end) {
      const { fn, ms } = state.timer;
      assert.ok(ms >= 1000 && ms <= 60000, `delay ${ms}`);
      state.now += ms;
      state.timer = null;
      fn();
      await settle();
    }
  };
  return { schedule, state, runs, advance };
}

test('catches up at startup, then runs nightly', async (t) => {
  const { schedule, runs, advance } = setup(t);
  schedule.start();
  await advance('2026-06-26T12:00:00Z');
  assert.deepEqual(runs, ['2026-06-24T12:00', '2026-06-25T03:00', '2026-06-26T03:00']);
});
test('no catch-up after a recent backup; a future-dated one does not count', async (t) => {
  const recent = setup(t, { newest: '2026-06-23T13:00:00Z' });
  recent.schedule.start();
  await recent.advance('2026-06-24T23:00:00Z');
  assert.deepEqual(recent.runs, []);
  const future = setup(t, { newest: '2027-01-01T00:00:00Z' });
  future.schedule.start();
  await future.advance('2026-06-24T12:00:00Z');
  assert.deepEqual(future.runs, ['2026-06-24T12:00']);
});
test('retries after errors, waiting longer each time up to an hour', async (t) => {
  const { schedule, runs, advance } = setup(t, { fail: 8 });
  schedule.start();
  await advance('2026-06-24T16:00:00Z');
  assert.deepEqual(runs.map((r) => r.slice(11)),
    ['12:00', '12:01', '12:03', '12:07', '12:15', '12:31', '13:03', '14:03', '15:03']);
});
test('no retry once a backup was made from the page', async (t) => {
  const { schedule, state, runs, advance } = setup(t, { fail: 1 });
  schedule.start();
  await advance('2026-06-24T12:00:30Z');
  state.newest = '2026-06-24T12:00:30Z';
  await advance('2026-06-24T13:00:00Z');
  assert.equal(runs.length, 1);
});
test('skips while there is no data', async (t) => {
  const { schedule, state, runs, advance } = setup(t, { data: false });
  schedule.start();
  await advance('2026-06-24T20:00:00Z');
  state.data = true;
  await advance('2026-06-25T12:00:00Z');
  assert.deepEqual(runs, ['2026-06-25T03:00']);
});
test('an unexpected error is reported and the schedule goes on', async (t) => {
  const { schedule, state, runs, advance } = setup(t);
  state.listFails = 1;
  schedule.start();
  await advance('2026-06-25T12:00:00Z');
  assert.deepEqual(state.errors, ['unreadable']);
  assert.deepEqual(runs, ['2026-06-24T12:01', '2026-06-25T03:00']);
});
test('follows a changed time zone and a jumped clock', async (t) => {
  const { schedule, state, runs, advance } = setup(t, { newest: '2026-06-24T11:00:00Z' });
  schedule.start();
  state.zone = 'Asia/Kolkata';
  await advance('2026-06-24T22:00:00Z');
  assert.deepEqual(runs, ['2026-06-24T21:30']);
  state.now = Date.parse('2026-06-27T12:00:00Z'); // the machine slept
  await advance('2026-06-27T12:05:00Z');
  assert.equal(runs.length, 2);
});
test('a clock set back does not put off the next runs', async (t) => {
  const { schedule, state, runs, advance } = setup(t, { newest: '2026-06-24T11:00:00Z' });
  schedule.start();
  await advance('2026-06-26T12:00:00Z');
  state.now = Date.parse('2026-06-20T01:00:00Z');
  await advance('2026-06-20T04:00:00Z');
  assert.deepEqual(runs.slice(2), ['2026-06-20T03:00']);
});
test('a clock set back does not put off a retry', async (t) => {
  const { schedule, state, runs, advance } = setup(t, { fail: 1 });
  schedule.start();
  await advance('2026-06-24T12:00:30Z');
  state.now = Date.parse('2026-06-20T12:00:00Z');
  state.newest = null;
  await advance('2026-06-20T12:05:00Z');
  assert.equal(runs.length, 2);
});
test('stop ends it, also during a backup', async (t) => {
  const { schedule, state } = setup(t);
  schedule.start();
  schedule.stop();
  await new Promise((r) => setImmediate(r));
  assert.equal(state.timer, null);
});
