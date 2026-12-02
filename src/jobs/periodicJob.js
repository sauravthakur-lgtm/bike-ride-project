/**
 * Minimal in-process scheduler (no extra infrastructure). Guarantees:
 * - at most one run at a time in this process (overlapping triggers are skipped);
 * - errors are logged and never crash the process;
 * - timers are unref'd so they do not keep the process alive.
 * Cross-process overlap is the task's own responsibility (e.g. an advisory lock).
 */
function createPeriodicJob({ name, task, intervalMs, initialDelayMs = intervalMs, logger = console }) {
  let current = null;
  let timer = null;

  function runOnce() {
    if (current) return Promise.resolve({ status: 'already_running' });
    current = (async () => {
      try {
        return await task();
      } catch (err) {
        logger.error(`${name} failed: ${err.name}: ${err.message}`);
        return { status: 'failed' };
      } finally {
        current = null;
      }
    })();
    return current;
  }

  function schedule(delay) {
    timer = setTimeout(async () => {
      await runOnce();
      if (timer) schedule(intervalMs);
    }, delay);
    timer.unref();
  }

  return {
    start() {
      if (!timer) schedule(initialDelayMs);
    },
    async stop() {
      clearTimeout(timer);
      timer = null;
      await current;
    },
    runOnce,
    isRunning: () => current !== null,
  };
}

module.exports = { createPeriodicJob };
