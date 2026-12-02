const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { captainLocationUpdate } = require('../../src/modules/locations/location.validation');
const { CaptainLocationGuard, distanceMeters } = require('../../src/modules/locations/captainLocationGuard');

const SHIMLA = { latitude: 31.1048, longitude: 77.1734 };
const fix = (overrides = {}) => ({ rideId: crypto.randomUUID(), ...SHIMLA, recordedAt: new Date().toISOString(), ...overrides });
const errorOf = (value) => captainLocationUpdate.validate(value).error?.details[0].path.join('.');

test('location payload validation', () => {
  assert.equal(errorOf(fix({ accuracy: 8, heading: 270, speed: 11.5 })), undefined);
  assert.equal(errorOf(fix({ latitude: 90, longitude: -180 })), undefined, 'boundaries allowed');

  const invalid = {
    latitude: [90.0001, -91, '31.1', null, Number.NaN, Number.POSITIVE_INFINITY],
    longitude: [180.5, -181, '77.1'],
    accuracy: [-1, 1001],
    heading: [-0.1, 361],
    speed: [-1, 71],
    recordedAt: ['yesterday', 12345, ''],
    rideId: ['not-a-uuid', undefined],
  };
  for (const [field, values] of Object.entries(invalid)) {
    for (const value of values) assert.equal(errorOf(fix({ [field]: value })), field, `${field}=${String(value)}`);
  }
  assert.equal(errorOf({ ...fix(), latitude: undefined }), 'latitude');
  assert.ok(captainLocationUpdate.validate(fix({ captainId: crypto.randomUUID() })).error, 'client cannot name a captain');
  assert.ok(captainLocationUpdate.validate(fix({ userId: 'x' })).error);
});

test('distance helper', () => {
  // Shimla to Manali is about 120 km as the crow flies.
  const km = distanceMeters(SHIMLA, { latitude: 32.2432, longitude: 77.1892 }) / 1000;
  assert.ok(km > 120 && km < 130, String(km));
  assert.equal(distanceMeters(SHIMLA, SHIMLA), 0);
});

function guardAt(start = Date.parse('2026-12-02T10:00:00Z'), options = {}) {
  let now = start;
  const guard = new CaptainLocationGuard({ now: () => now, ...options });
  return { guard, advance: (ms) => (now += ms), at: (offsetMs = 0) => new Date(now + offsetMs).toISOString() };
}

test('guard: rate limiting per captain', () => {
  const { guard, advance, at } = guardAt();
  assert.deepEqual(guard.check('c1', fix({ recordedAt: at() })), { ok: true, persist: true });
  advance(1000);
  assert.deepEqual(guard.check('c1', fix({ recordedAt: at() })), { ok: false, code: 'RATE_LIMITED' });
  assert.equal(guard.check('c2', fix({ recordedAt: at() })).ok, true, 'other captains are independent');
  advance(1000);
  assert.equal(guard.check('c1', fix({ recordedAt: at() })).ok, true);
});

test('guard: stale, future and out-of-order fixes are rejected', () => {
  const { guard, advance, at } = guardAt();
  assert.equal(guard.check('c1', fix({ recordedAt: at(-31000) })).code, 'STALE');
  assert.equal(guard.check('c1', fix({ recordedAt: at(6000) })).code, 'FUTURE_TIMESTAMP');
  assert.equal(guard.check('c1', fix({ recordedAt: at(-1000) })).ok, true);
  advance(3000);
  assert.equal(guard.check('c1', fix({ recordedAt: at(-5000) })).code, 'OUT_OF_ORDER', 'older than the last accepted fix');
  assert.equal(guard.check('c1', fix({ recordedAt: at(-1000) })).ok, true, 'newer fix accepted');
});

test('guard: impossible jumps are rejected', () => {
  const { guard, advance, at } = guardAt();
  assert.equal(guard.check('c1', fix({ recordedAt: at() })).ok, true);
  advance(5000);
  // 120 km in 5 seconds.
  assert.equal(guard.check('c1', fix({ latitude: 32.2432, longitude: 77.1892, recordedAt: at() })).code, 'IMPLAUSIBLE_JUMP');
  // 100 m in 5 seconds (72 km/h) is fine.
  assert.equal(guard.check('c1', fix({ latitude: SHIMLA.latitude + 0.0009, recordedAt: at() })).ok, true);
});

test('guard: database writes are throttled by time and distance', () => {
  const { guard, advance, at } = guardAt();
  const step = (dLat) => {
    advance(3000);
    return guard.check('c1', fix({ latitude: SHIMLA.latitude + dLat, recordedAt: at() }));
  };
  assert.equal(guard.check('c1', fix({ recordedAt: at() })).persist, true, 'first fix is written');
  assert.equal(step(0.0001).persist, false, '11 m after 3 s: relay only');
  assert.equal(step(0.0002).persist, false, '22 m after 6 s: relay only');
  assert.equal(step(0.0006).persist, true, '67 m from the last write: written');
  for (let i = 0; i < 4; i += 1) assert.equal(step(0.0006).persist, false);
  assert.equal(step(0.0006).persist, true, 'stationary for 15 s: written');
  guard.forget('c1');
  assert.equal(guard.state.size, 0);
});
