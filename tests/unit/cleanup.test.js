const test = require('node:test');
const assert = require('node:assert/strict');

const { getProtectionReason, formatCleanupResult } = require('../../src/modules/users/unverifiedAccountCleanup.service');
const { createPeriodicJob } = require('../../src/jobs/periodicJob');

const base = { role: 'customer', isActive: true, phoneVerifiedAt: null, captainStatus: null, vehicleCount: 0 };

test('cleanup deletes only unverified, untouched customer and captain accounts', () => {
  assert.equal(getProtectionReason(base), null);
  assert.equal(getProtectionReason({ ...base, role: 'captain', captainStatus: 'pending' }), null);
  assert.equal(getProtectionReason({ ...base, phoneVerifiedAt: new Date() }), 'mobile_verified');
  assert.equal(getProtectionReason({ ...base, role: 'admin' }), 'protected_role');
  assert.equal(getProtectionReason({ ...base, isActive: false }), 'disabled_by_admin');
  assert.equal(getProtectionReason({ ...base, role: 'captain', captainStatus: 'verified' }), 'approved_captain');
  for (const status of ['under_review', 'rejected', 'suspended']) {
    assert.equal(getProtectionReason({ ...base, role: 'captain', captainStatus: status }), 'captain_review_started');
  }
  assert.equal(getProtectionReason({ ...base, role: 'captain', captainStatus: 'pending', vehicleCount: 1 }), 'has_vehicles');
});

test('cleanup summary contains counts only', () => {
  const line = formatCleanupResult({
    status: 'completed',
    dryRun: false,
    scanned: 4,
    deleted: { customer: 2, captain: 1 },
    skipped: { approved_captain: 1 },
  });
  assert.equal(line, 'Unverified account cleanup: scanned=4 deleted customers=2 captains=1 skipped: approved_captain=1');
  assert.match(formatCleanupResult({ status: 'already_running' }), /another run is in progress/);
});

test('periodic job never overlaps and survives task errors', async () => {
  let release;
  let runs = 0;
  const logged = [];
  const job = createPeriodicJob({
    name: 'Test job',
    intervalMs: 1000,
    logger: { error: (m) => logged.push(m), log() {} },
    task: () => {
      runs += 1;
      if (runs === 2) return Promise.reject(new Error('boom'));
      return new Promise((resolve) => {
        release = () => resolve({ status: 'completed' });
      });
    },
  });

  const first = job.runOnce();
  assert.equal(job.isRunning(), true);
  assert.deepEqual(await job.runOnce(), { status: 'already_running' });
  assert.equal(runs, 1);
  release();
  assert.deepEqual(await first, { status: 'completed' });
  assert.equal(job.isRunning(), false);

  assert.deepEqual(await job.runOnce(), { status: 'failed' });
  assert.deepEqual(logged, ['Test job failed: Error: boom']);
});

test('periodic job runs on its schedule and stops cleanly', async () => {
  let runs = 0;
  const job = createPeriodicJob({ name: 'Tick', intervalMs: 10, initialDelayMs: 5, task: async () => (runs += 1) });
  job.start();
  job.start(); // second start is ignored
  await new Promise((r) => setTimeout(r, 80));
  await job.stop();
  const after = runs;
  assert.ok(after >= 2, `ran ${after} times`);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(runs, after, 'no runs after stop');
});
