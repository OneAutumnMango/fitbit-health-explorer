// scheduler.js — runs the sync job periodically and on demand, and backfill steps in
// between. Only one of them runs at a time.
function createScheduler({ run, step, intervalMs = 3600000, stepDelayMs = 1000 }) {
  let current = null; // the sync run, queued or in progress
  let stepping = null; // the backfill step in progress; never rejects
  let timer = null;
  let lastError = null;
  let lastFailed = [];
  let looping = false;
  let paused = false;
  let stopped = false;
  let backfillError = null;
  let endDelay = null;

  const delay = () => new Promise((resolve) => {
    const wait = setTimeout(resolve, stepDelayMs);
    endDelay = () => { clearTimeout(wait); resolve(); };
  });

  // Steps until nothing remains, a step fails or a run is due. The end of every
  // run starts it again.
  async function backfill() {
    if (!step || looping) return;
    looping = true;
    while (!stopped && !paused && !current) {
      stepping = Promise.resolve().then(step).then((result) => {
        // A step that found nothing to do says nothing about the last failure.
        if (!result?.idle) backfillError = null;
        return !!result?.remaining;
      }, (e) => {
        paused = true;
        backfillError = e.message;
        console.error(`[backfill] paused: ${e.message}`);
        return false;
      });
      const remaining = await stepping;
      stepping = null;
      if (!remaining || stopped) break;
      await delay();
    }
    looping = false;
  }

  // Joins the run in progress if there is one. Waits for a backfill step in
  // progress first. Never rejects.
  function runNow() {
    if (!current) {
      current = Promise.resolve(stepping)
        .then(run)
        .then((result) => {
          lastError = null;
          lastFailed = result?.failed || [];
          return result;
        }, (e) => {
          lastError = e.message;
          lastFailed = [];
          console.error(`[sync] failed: ${e.message}`);
        })
        .finally(() => {
          current = null;
          paused = false;
          backfill();
        });
    }
    return current;
  }

  return {
    runNow,
    start() {
      if (timer) return;
      stopped = false;
      timer = setInterval(runNow, intervalMs);
      runNow();
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      timer = null;
      endDelay?.();
    },
    status: () => ({
      running: !!current, lastError, lastFailed, backfilling: looping && !stopped, backfillError,
    }),
  };
}

module.exports = { createScheduler };
