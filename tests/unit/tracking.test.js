const test = require('node:test');
const assert = require('node:assert/strict');

const env = require('../../src/config/env');
const tracking = require('../../src/modules/locations/rideTracking.service');

const ride = (overrides = {}) => ({
  id: 'r1',
  status: 'accepted',
  customerId: 'cust-1',
  captainId: 'cap-1',
  captainUserId: 'cap-user-1',
  captainStatus: 'verified',
  captainActive: true,
  ...overrides,
});
const customer = { id: 'cust-1', role: 'customer' };
const otherCustomer = { id: 'cust-2', role: 'customer' };
const captain = { id: 'cap-user-1', role: 'captain' };
const otherCaptain = { id: 'cap-user-2', role: 'captain' };
const admin = { id: 'admin-1', role: 'admin' };

test('tracking runs only while a captain is assigned and the trip is not over', () => {
  assert.deepEqual(tracking.TRACKABLE_STATUSES, ['accepted', 'arriving', 'in_progress']);
  assert.equal(tracking.trackingRoom('abc'), 'ride:abc:tracking');
});

test('subscription: own ride only, admins only when enabled and with a reason', () => {
  for (const status of ['accepted', 'arriving', 'in_progress']) {
    assert.deepEqual(tracking.decideSubscription(customer, ride({ status })), { ok: true }, status);
  }
  for (const status of ['requested', 'searching', 'completed', 'cancelled']) {
    const d = tracking.decideSubscription(customer, ride({ status }));
    assert.equal(d.code, 'TRACKING_NOT_ACTIVE', status);
    assert.equal(d.status, status);
  }
  assert.equal(tracking.decideSubscription(otherCustomer, ride()).code, 'RIDE_NOT_FOUND', "another customer's ride");
  assert.equal(tracking.decideSubscription(otherCustomer, ride({ status: 'completed' })).code, 'RIDE_NOT_FOUND', 'status not leaked');
  assert.equal(tracking.decideSubscription(customer, null).code, 'RIDE_NOT_FOUND');
  assert.equal(tracking.decideSubscription(captain, ride()).code, 'NOT_ALLOWED', 'captains publish, not subscribe');

  assert.match(tracking.decideSubscription(admin, ride(), { reason: 'Safety check', adminTrackingEnabled: false }).message, /disabled/);
  assert.match(tracking.decideSubscription(admin, ride(), { adminTrackingEnabled: true }).message, /reason is required/);
  assert.deepEqual(tracking.decideSubscription(admin, ride(), { reason: 'Safety check', adminTrackingEnabled: true }), { ok: true });
  assert.equal(tracking.decideSubscription(admin, ride({ status: 'completed' }), { reason: 'x', adminTrackingEnabled: true }).code, 'TRACKING_NOT_ACTIVE');
  assert.equal(env.ADMIN_LIVE_TRACKING_ENABLED, false, 'admin tracking is off by default');
  assert.equal(tracking.decideSubscription(admin, ride(), { reason: 'Safety check' }).code, 'NOT_ALLOWED');
});

test("captain updates: only the assigned, approved, active captain of a trackable ride", () => {
  assert.deepEqual(tracking.decideCaptainUpdate(captain, ride()), { ok: true });
  assert.deepEqual(tracking.decideCaptainUpdate(captain, ride({ status: 'in_progress' })), { ok: true });
  assert.equal(tracking.decideCaptainUpdate(otherCaptain, ride()).code, 'RIDE_NOT_FOUND');
  assert.equal(tracking.decideCaptainUpdate(captain, null).code, 'RIDE_NOT_FOUND');
  assert.equal(tracking.decideCaptainUpdate(captain, ride({ captainUserId: null, status: 'searching' })).code, 'RIDE_NOT_FOUND');
  assert.equal(tracking.decideCaptainUpdate(customer, ride()).code, 'NOT_ALLOWED');
  assert.equal(tracking.decideCaptainUpdate(admin, ride()).code, 'NOT_ALLOWED');
  assert.equal(tracking.decideCaptainUpdate(captain, ride({ captainStatus: 'suspended' })).code, 'NOT_ALLOWED');
  assert.equal(tracking.decideCaptainUpdate(captain, ride({ captainActive: false })).code, 'NOT_ALLOWED');
  for (const status of ['completed', 'cancelled']) assert.equal(tracking.decideCaptainUpdate(captain, ride({ status })).code, 'TRACKING_NOT_ACTIVE');
});

test('subscribers get only the location fields', () => {
  const payload = tracking.toLocationPayload('r1', {
    rideId: 'r1',
    latitude: 31.1,
    longitude: 77.17,
    speed: 8,
    recordedAt: new Date('2026-12-02T10:00:00Z'),
    captainId: 'should-not-leak',
  });
  assert.deepEqual(payload, {
    rideId: 'r1',
    latitude: 31.1,
    longitude: 77.17,
    accuracy: null,
    heading: null,
    speed: 8,
    recordedAt: '2026-12-02T10:00:00.000Z',
  });
});

test('location guard is built from the configured limits', () => {
  const guard = tracking.createLocationGuard();
  assert.equal(guard.minIntervalMs, env.LOCATION_MIN_INTERVAL_MS);
  assert.equal(guard.maxAgeMs, env.LOCATION_MAX_AGE_SECONDS * 1000);
  assert.equal(guard.maxFutureSkewMs, env.LOCATION_MAX_FUTURE_SKEW_SECONDS * 1000);
  assert.equal(guard.maxSpeedMps, env.LOCATION_MAX_SPEED_MPS);
  assert.equal(guard.persistIntervalMs, env.LOCATION_PERSIST_INTERVAL_SECONDS * 1000);
  assert.equal(guard.persistDistanceMeters, env.LOCATION_PERSIST_DISTANCE_METERS);
  // Defaults are the original Phase 3 values (not loosened).
  assert.deepEqual(
    [guard.minIntervalMs, guard.maxAgeMs, guard.maxFutureSkewMs, guard.maxSpeedMps],
    [2000, 30000, 5000, 70],
  );
});

test('per-socket event limiter', () => {
  let now = 0;
  const allow = tracking.createEventLimiter({ limit: 3, windowMs: 1000, now: () => now });
  assert.deepEqual([allow(), allow(), allow(), allow()], [true, true, true, false]);
  now = 1000;
  assert.equal(allow(), true, 'new window');
});

test('ride access cache: hits within TTL, reloads after invalidation or expiry', async () => {
  let now = 0;
  let loads = 0;
  const cache = tracking.createRideAccessCache({ ttlMs: 100, now: () => now, load: async (id) => (loads += 1, id === 'missing' ? null : ride({ id })) });
  await cache.get('r1');
  await cache.get('r1');
  assert.equal(loads, 1);
  cache.invalidate('r1');
  await cache.get('r1');
  assert.equal(loads, 2);
  now = 150;
  await cache.get('r1');
  assert.equal(loads, 3);
  assert.equal(await cache.get('missing'), null);
  assert.equal(cache.peek('missing'), null, 'misses are not cached');
  now = 500;
  cache.prune();
  assert.equal(cache.size, 0);
});
