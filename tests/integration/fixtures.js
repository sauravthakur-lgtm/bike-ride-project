// Ride-world fixtures for integration tests (test database only): a test service zone,
// an admin, test pricing, a test routing stub, and helpers for captains, customers and rides.
const assert = require('node:assert/strict');
const h = require('./helpers');
const { createAdmin } = require('../../src/modules/admin/adminAccount.service');
const { setRoutingProvider } = require('../../src/modules/locations/routing');
const { distanceMeters } = require('../../src/modules/locations/captainLocationGuard');

/**
 * TEST-ONLY routing stub (no network): road distance = 1.3 × straight line, 8 m/s average.
 * Real deployments use the configured provider (ROUTING_PROVIDER).
 */
const mockRouting = {
  name: 'test-stub',
  isAvailable: () => true,
  async route({ origin, destination }) {
    const meters = Math.round(distanceMeters(origin, destination) * 1.3);
    return { distanceMeters: meters, durationSeconds: Math.max(60, Math.round(meters / 8)) };
  },
};
// TEST-ONLY pricing values (not production prices).
const TEST_PRICING = { baseFare: 25, perKmRate: 8, perMinuteRate: 1, minimumFare: 40, hillMultiplier: 1.2, waitingChargePerMinute: 2 };

const square = (west, south, east, north) => ({
  type: 'Polygon',
  coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
});
// Test fixtures: a rectangle around central Shimla and one around Manali.
const SHIMLA_ZONE = square(77.1, 31.05, 77.25, 31.15);
const MANALI_ZONE = square(77.15, 32.2, 77.22, 32.28);
const MALL_ROAD = { latitude: 31.1048, longitude: 77.1734, address: 'The Mall, Shimla' };
const SANJAULI = { latitude: 31.1065, longitude: 77.198, address: 'Sanjauli Chowk, Shimla' };
const NEAR_MALL = { latitude: 31.1, longitude: 77.17 };
const MANALI = { latitude: 32.2432, longitude: 77.1892, address: 'Mall Road, Manali' };
const DELHI = { latitude: 28.6139, longitude: 77.209, address: 'Connaught Place, Delhi' };
const ADMIN_PASSWORD = 'admin-pass-2026';

/** Creates an admin, test pricing for every vehicle type and the routing stub; returns fixture builders. */
async function createRideWorld({ pricing = true } = {}) {
  const { api, post, signIn, newMobile } = h;
  setRoutingProvider(mockRouting);
  const adminMobile = newMobile();
  await createAdmin({ fullName: 'Test Admin', mobile: adminMobile, password: ADMIN_PASSWORD });
  const adminLogin = await post('/admin/login', { mobile: adminMobile, password: ADMIN_PASSWORD });
  assert.equal(adminLogin.status, 200, JSON.stringify(adminLogin.body));
  const admin = adminLogin.body.data;
  const asAdmin = (method, p, body) => api(method, `/admin${p}`, { body, token: admin.tokens.accessToken });
  if (pricing) {
    for (const vehicleType of ['bike', 'scooty', 'car']) {
      const res = await asAdmin('post', '/pricing', { vehicleType, ...TEST_PRICING, activate: true });
      assert.equal(res.status, 201, JSON.stringify(res.body));
    }
  }

  let licence = 0;
  /** Registers and signs in a captain; optionally approves them and a vehicle, and goes online. */
  async function makeCaptain({ approve = true, vehicleType = 'bike', commercial = true, online = true, withLicence = true } = {}) {
    const mobile = newMobile();
    licence += 1;
    const reg = await post('/captain/register', {
      fullName: `Captain ${String.fromCharCode(65 + (licence % 26))}${String.fromCharCode(65 + Math.floor(licence / 26))}`,
      mobile,
      ...(withLicence && { licenceNumber: `HP0120200${String(licence).padStart(6, '0')}`, licenceExpiry: '2031-01-01' }),
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    const captainId = reg.body.data.captainProfile.id;
    let session = await signIn('captain', mobile);
    const token = () => session.tokens.accessToken;
    let vehicleId = null;
    if (approve) assert.equal((await asAdmin('post', `/captains/${captainId}/approve`)).status, 200);
    if (vehicleType) {
      const v = await api('post', '/captains/me/vehicles', {
        token: token(),
        body: { type: vehicleType, registrationNumber: `HP01AB${String(1000 + licence)}`, make: 'Hero', model: 'Splendor' },
      });
      assert.equal(v.status, 201, JSON.stringify(v.body));
      vehicleId = v.body.data.vehicle.id;
      if (approve) {
        const body = commercial
          ? { insuranceExpiry: '2030-01-01', commercialApproved: true, permitNumber: 'HP-CP-1234', permitExpiry: '2030-01-01' }
          : { insuranceExpiry: '2030-01-01' };
        assert.equal((await asAdmin('post', `/vehicles/${vehicleId}/approve`, body)).status, 200);
      }
    }
    if (online) {
      const res = await api('post', '/captains/me/online', { token: token(), body: NEAR_MALL });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    }
    return { mobile, captainId, vehicleId, token, userId: session.user.id, refresh: async () => (session = await signIn('captain', mobile)) };
  }
  const makeCustomer = async () => signIn('customer', newMobile(), { fullName: 'Test Customer' });
  const estimate = (customer, { vehicleType = 'bike', pickup = MALL_ROAD, destination = SANJAULI } = {}) =>
    api('post', '/rides/estimate', { token: customer.tokens.accessToken, body: { vehicleType, pickup, destination } });
  /** Gets a quote, then books with it. Returns the failing estimate response if there is no quote. */
  async function requestRide(customer, body = {}) {
    const ride = { vehicleType: 'bike', pickup: MALL_ROAD, destination: SANJAULI, ...body };
    const quote = await estimate(customer, ride);
    if (quote.status !== 201) return quote;
    return api('post', '/rides', { token: customer.tokens.accessToken, body: { ...ride, quoteId: quote.body.data.quote.id } });
  }

  return { admin, adminMobile, asAdmin, makeCaptain, makeCustomer, estimate, requestRide };
}

module.exports = { mockRouting, TEST_PRICING, square, SHIMLA_ZONE, MANALI_ZONE, MALL_ROAD, SANJAULI, NEAR_MALL, MANALI, DELHI, ADMIN_PASSWORD, createRideWorld };
