// backup-schedule.js — a backup every night at a wall-clock time, one at startup
// if the last is more than a day old, and retries after a failure.
const { FUTURE_SLACK_MS } = require('./backup');

const DAY_MS = 86400000;
const TICK_MS = 60000; // never sleeps longer, so a suspended machine or moved clock is noticed
const RETRY_MS = 60000; // doubled after each further failure
const MAX_RETRY_MS = 3600000;

// The wall-clock time of an instant in a zone, as if it were UTC.
function wallClock(instant, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(instant).map((p) => [p.type, Number(p.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

// The instant the zone's clock shows `wall`. A repeated time gives the first; a
// skipped one gives the first instant after the gap.
function instantOf(wall, timeZone) {
  const offset = (at) => wallClock(at, timeZone) - at;
  const guesses = [wall - offset(wall - 1.5 * DAY_MS), wall - offset(wall + 1.5 * DAY_MS)].sort((a, b) => a - b);
  const exact = guesses.find((at) => wallClock(at, timeZone) === wall);
  if (exact !== undefined) return exact;
  let [low, high] = guesses;
  while (high - low > 1000) {
    const mid = low + Math.floor((high - low) / 2000) * 1000;
    if (wallClock(mid, timeZone) < wall) low = mid;
    else high = mid;
  }
  return high;
}

// The first `time` ('HH:MM') in the zone strictly after `now`.
function nextRun(now, time, timeZone) {
  const [hours, minutes] = time.split(':').map(Number);
  const today = Math.floor(wallClock(now, timeZone) / DAY_MS) * DAY_MS;
  for (let day = 0; ; day++) {
    const at = instantOf(today + day * DAY_MS + (hours * 60 + minutes) * 60000, timeZone);
    if (at > now) return at;
  }
}

function createBackupSchedule({
  backups, time, timeZone, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let timer = null;
  let stopped = true;
  let catchUp = true;
  let due = null; // the next nightly run
  let retryAt = null;
  let failures = 0;
  let failedAt = null;

  const latest = () => Math.max(-Infinity, ...backups.list()
    .map((b) => b.time).filter((t) => t <= now() + FUTURE_SLACK_MS));

  async function tick() {
    try {
      let run = false;
      if (catchUp) {
        run = now() - latest() > DAY_MS;
        catchUp = false;
      } else run = due !== null && now() >= due;
      // Worked out afresh each time, so that a clock set back or a changed zone
      // cannot leave it far off.
      due = nextRun(now(), time, timeZone());
      if (retryAt !== null && retryAt - now() > MAX_RETRY_MS) retryAt = now();
      // A backup made meanwhile, from the page, makes a retry unnecessary.
      // (names carry whole seconds)
      if (retryAt !== null && now() >= retryAt) {
        run ||= latest() < failedAt - 1000;
        retryAt = null;
      }
      if (run) retryAt = null;
      if (run && backups.hasData()) {
        try {
          await backups.create(); // records its own failure
          failures = 0;
        } catch {
          failedAt = now();
          retryAt = failedAt + Math.min(RETRY_MS * 2 ** failures++, MAX_RETRY_MS);
        }
      }
    } catch (e) {
      // Whatever went wrong, say so and look again: the schedule never ends.
      backups.report(e);
    }
    if (stopped) return;
    const wait = Math.min(TICK_MS, ...[due, retryAt].filter((at) => at !== null).map((at) => at - now()));
    timer = setTimer(tick, Math.max(1000, wait || TICK_MS));
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      catchUp = true;
      tick();
    },
    stop() {
      stopped = true;
      clearTimer(timer);
      timer = null;
    },
  };
}

module.exports = { nextRun, createBackupSchedule };
