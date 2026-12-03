// scheduler.js — runs the sync job hourly and on demand, one run at a time.
function createScheduler({ run, intervalMs = 3600000 }) {
  let current = null;
  let timer = null;
  let lastError = null;
  let lastFailed = [];

  // Joins the run in progress if there is one. Never rejects.
  function runNow() {
    if (!current) {
      current = Promise.resolve()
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
        .finally(() => { current = null; });
    }
    return current;
  }

  return {
    runNow,
    start() {
      if (timer) return;
      timer = setInterval(runNow, intervalMs);
      runNow();
    },
    stop() { clearInterval(timer); timer = null; },
    status: () => ({ running: !!current, lastError, lastFailed }),
  };
}

module.exports = { createScheduler };
