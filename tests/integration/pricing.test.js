// Runs against pahadiride_test_db only. Booking is enabled for this suite; pricing values and the
// routing stub are test fixtures, not production data.
process.env.RIDE_BOOKING_ENABLED = 'true';
process.env.RIDE_RATE_LIMIT_MAX_REQUESTS = '100000';
const h = require('./helpers');

const test = require('node:test');
const assert = require('node:assert/strict');

const env = require('../../src/config/env');
const { sequelize, FareQuote, PricingConfig, Ride } = require('../../src/database/models');
const { setOtpProvider } = require('../../src/modules/auth/otpProviders');
const { RoutingError, setRoutingProvider } = require('../../src/modules/locations/routing');
const { calculateFare } = require('../../src/modules/pricing/fareCalculator');
const { formatMinor } = require('../../src/utils/money');
const { SHIMLA_ZONE, MALL_ROAD, SANJAULI, MANALI, TEST_PRICING, mockRouting, createRideWorld } = require('./fixtures');

const { api } = h;

test('pricing, fare estimates and quotes', async (t) => {
  h.assertTestDatabase();
  assert.equal(env.ROUTING_PROVIDER, 'none', 'no real routing provider in tests');
  await h.truncateAll();
  setOtpProvider(h.mockProvider);
  t.after(async () => {
    setOtpProvider(null);
    setRoutingProvider(null);
    await h.truncateAll();
    await sequelize.close();
  });

  const world = await createRideWorld({ pricing: false });
  const { asAdmin } = world;
  const zone = (await asAdmin('post', '/service-zones', { name: 'Shimla core', boundary: SHIMLA_ZONE, isActive: true })).body.data.zone;
  const customer = await world.makeCustomer();
  const otherCustomer = await world.makeCustomer();
  const tokenOf = (c) => c.tokens.accessToken;
  const estimate = (c, body) => api('post', '/rides/estimate', { token: tokenOf(c), body: { vehicleType: 'bike', pickup: MALL_ROAD, destination: SANJAULI, ...body } });
  const book = (c, quoteId, body = {}) =>
    api('post', '/rides', { token: tokenOf(c), body: { vehicleType: 'bike', pickup: MALL_ROAD, destination: SANJAULI, quoteId, ...body } });
  const activeBike = async () => (await asAdmin('get', '/pricing?vehicleType=bike&active=true&serviceZoneId=global')).body.data.pricing[0];

  let bikeV1;
  let bikeV2;
  await t.test('admins create, activate and audit pricing; others cannot', async () => {
    const body = { vehicleType: 'bike', ...TEST_PRICING };
    assert.equal((await api('post', '/admin/pricing', { body })).status, 401);
    assert.equal((await api('post', '/admin/pricing', { body, token: tokenOf(customer) })).status, 403);
    const captain = await world.makeCaptain({ approve: false, vehicleType: null, online: false });
    assert.equal((await api('post', '/admin/pricing', { body, token: captain.token() })).status, 403);
    assert.equal((await api('get', '/admin/pricing', { token: captain.token() })).status, 403);

    for (const bad of [{ baseFare: -1 }, { hillMultiplier: 0.5 }, { perKmRate: 0 }, { baseFare: '25' }, { perKmRate: 8.125 }, { vehicleType: 'truck' }]) {
      assert.equal((await asAdmin('post', '/pricing', { ...body, ...bad })).status, 422, JSON.stringify(bad));
    }

    let res = await asAdmin('post', '/pricing', body);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    bikeV1 = res.body.data.pricing;
    assert.equal(bikeV1.version, 1);
    assert.equal(bikeV1.isActive, false, 'inactive until activated');
    assert.equal(bikeV1.baseFare, '25.00');
    assert.equal(bikeV1.hillMultiplier, '1.20');
    assert.equal(bikeV1.scope, 'global');

    res = await asAdmin('post', `/pricing/${bikeV1.id}/activate`);
    assert.equal(res.body.data.pricing.isActive, true);
    assert.equal((await asAdmin('post', `/pricing/${bikeV1.id}/activate`)).status, 409);

    res = await asAdmin('post', '/pricing', { ...body, baseFare: 20, activate: true });
    bikeV2 = res.body.data.pricing;
    assert.equal(bikeV2.version, 2);
    assert.equal(bikeV2.isActive, true);
    assert.equal((await asAdmin('get', `/pricing/${bikeV1.id}`)).body.data.pricing.isActive, false, 'previous one deactivated');
    assert.equal(await PricingConfig.count({ where: { vehicleType: 'bike', serviceZoneId: null, isActive: true } }), 1);

    const detail = (await asAdmin('get', `/pricing/${bikeV1.id}`)).body.data.pricing;
    assert.deepEqual(detail.audit.map((a) => a.action), ['created', 'activated', 'deactivated']);
    assert.ok(detail.audit.every((a) => a.actorUserId === world.admin.user.id));

    assert.equal((await asAdmin('post', '/pricing', { ...body, serviceZoneId: '00000000-0000-4000-8000-000000000000' })).status, 404);
    await assert.rejects(
      sequelize.query('UPDATE pricing_configs SET base_fare = 1 WHERE id = :id', { replacements: { id: bikeV2.id } }),
      /immutable/,
      'the database refuses in-place rate edits',
    );
    assert.equal((await asAdmin('post', '/pricing', { vehicleType: 'car', ...TEST_PRICING, perKmRate: 14, activate: true })).status, 201);
  });

  await t.test('updating pricing creates the next version and replaces the active one', async () => {
    const res = await asAdmin('patch', `/pricing/${bikeV2.id}`, { perKmRate: 9 });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const v3 = res.body.data.pricing;
    assert.deepEqual([v3.version, v3.isActive, v3.replacesId, v3.perKmRate, v3.baseFare], [3, true, bikeV2.id, '9.00', '20.00']);
    const old = (await asAdmin('get', `/pricing/${bikeV2.id}`)).body.data.pricing;
    assert.equal(old.isActive, false);
    assert.equal(old.perKmRate, '8.00', 'old version unchanged');
    assert.deepEqual(v3.audit[0].changes.changes, { perKmRate: { from: '8.00', to: '9.00' } });
    assert.equal((await asAdmin('patch', `/pricing/${v3.id}`, { vehicleType: 'car' })).status, 422);
    assert.equal((await asAdmin('patch', `/pricing/${v3.id}`, {})).status, 422);
  });

  await t.test('estimates need a working routing provider', async () => {
    setRoutingProvider(null); // ROUTING_PROVIDER=none in tests
    let res = await estimate(customer);
    assert.equal(res.status, 503);
    assert.match(res.body.message, /no routing provider/);
    const failing = (fn) => setRoutingProvider({ name: 'stub', isAvailable: () => true, route: fn });
    failing(async () => {
      throw new RoutingError('timeout');
    });
    t.mock.method(console, 'error', () => {});
    assert.equal((await estimate(customer)).status, 503, 'timeout');
    failing(async () => ({ distanceMeters: 100, durationSeconds: 60 }));
    assert.equal((await estimate(customer)).status, 503, 'shorter than the straight line: invalid provider answer');
    failing(async () => ({ distanceMeters: '3000', durationSeconds: 60 }));
    assert.equal((await estimate(customer)).status, 503, 'non-numeric provider answer');
    failing(async () => {
      throw new RoutingError('no_route');
    });
    res = await estimate(customer);
    assert.equal(res.status, 422);
    assert.match(res.body.message, /No drivable route/);
    failing(async () => ({ distanceMeters: env.ROUTE_MAX_DISTANCE_METERS + 1, durationSeconds: 36000 }));
    assert.equal((await estimate(customer)).status, 422, 'very long route');
    setRoutingProvider(mockRouting);
    assert.equal(await FareQuote.count(), 0, 'no quotes from failed estimates');
  });

  await t.test('customer estimate returns a server-calculated breakdown', async () => {
    const res = await estimate(customer);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { quote } = res.body.data;
    const pricing = await activeBike();
    const route = await mockRouting.route({ origin: MALL_ROAD, destination: SANJAULI });
    const expected = calculateFare(pricing, { ...route, hillRoute: false });
    assert.equal(quote.distanceMeters, route.distanceMeters);
    assert.equal(quote.durationSeconds, route.durationSeconds);
    assert.equal(quote.hillRoute, false);
    assert.equal(quote.pricingVersion, 3);
    assert.equal(quote.currency, 'INR');
    assert.equal(quote.totalFare, formatMinor(expected.total));
    for (const k of ['baseFare', 'distanceFare', 'timeFare', 'hillAdjustment', 'minimumFareAdjustment', 'roundingAdjustment']) {
      assert.equal(quote.fare[k], formatMinor(expected[k]), k);
    }
    assert.equal(Date.parse(quote.expiresAt) - Date.parse(quote.createdAt), env.FARE_QUOTE_TTL_SECONDS * 1000);
    assert.equal((await FareQuote.findByPk(quote.id)).customerId, customer.user.id);

    const captain = await world.makeCaptain({ approve: false, vehicleType: null, online: false });
    assert.equal((await api('post', '/rides/estimate', { token: captain.token(), body: { vehicleType: 'bike', pickup: MALL_ROAD, destination: SANJAULI } })).status, 403);
    assert.equal((await api('post', '/rides/estimate', { body: {} })).status, 401);
  });

  await t.test('estimate edge cases fail safely', async () => {
    let res = await estimate(customer, { destination: { ...MANALI, latitude: 32.25 }, pickup: MANALI });
    assert.equal(res.status, 422);
    assert.equal(res.body.message, 'Location not serviceable');
    res = await estimate(customer, { destination: { latitude: 31.17, longitude: 77.3 } }); // inside HP, outside the zone
    assert.equal(res.body.errors[0].field, 'body.destination');
    assert.equal((await estimate(customer, { pickup: { ...MALL_ROAD, latitude: 95 } })).status, 422);
    assert.equal((await estimate(customer, { vehicleType: 'truck' })).status, 422);
    assert.equal((await estimate(customer, { destination: MALL_ROAD })).status, 422, 'zero distance');
    assert.equal((await estimate(customer, { totalFare: 1 })).status, 422, 'client fare');
    assert.equal((await estimate(customer, { hillRoute: true })).status, 422, 'client hill flag');
    assert.equal((await estimate(customer, { distanceMeters: 10 })).status, 422, 'client distance');
    res = await estimate(customer, { vehicleType: 'scooty' });
    assert.equal(res.status, 503, 'no pricing for scooties');
    assert.match(res.body.message, /not configured/);
    const car = (await asAdmin('get', '/pricing?vehicleType=car&active=true')).body.data.pricing[0];
    await asAdmin('post', `/pricing/${car.id}/deactivate`);
    assert.equal((await estimate(customer, { vehicleType: 'car' })).status, 503, 'inactive pricing');
    await asAdmin('post', `/pricing/${car.id}/activate`);
    assert.equal((await estimate(customer, { vehicleType: 'car' })).status, 201);
  });

  await t.test('hill pricing and zone pricing are decided by the server', async () => {
    assert.equal((await asAdmin('patch', `/service-zones/${zone.id}`, { hillPricing: true })).body.data.zone.hillPricing, true);
    const hill = (await estimate(customer)).body.data.quote;
    assert.equal(hill.hillRoute, true);
    const pricing = await activeBike();
    const expected = calculateFare(pricing, { distanceMeters: hill.distanceMeters, durationSeconds: hill.durationSeconds, hillRoute: true });
    assert.ok(expected.hillAdjustment > 0);
    assert.equal(hill.fare.hillAdjustment, formatMinor(expected.hillAdjustment));
    assert.equal(hill.totalFare, formatMinor(expected.total));
    await asAdmin('patch', `/service-zones/${zone.id}`, { hillPricing: false });

    const zonal = (await asAdmin('post', '/pricing', { vehicleType: 'bike', serviceZoneId: zone.id, ...TEST_PRICING, baseFare: 30, activate: true })).body.data.pricing;
    assert.equal(zonal.scope, 'zone');
    const q = (await estimate(customer)).body.data.quote;
    assert.equal(q.fare.rates.baseFare, '30.00', "the zone's own pricing wins");
    assert.equal(q.pricingVersion, 1);
    await asAdmin('post', `/pricing/${zonal.id}/deactivate`);
    assert.equal((await estimate(customer)).body.data.quote.fare.rates.baseFare, '20.00', 'falls back to global');
  });

  let bookedRide;
  await t.test('quotes are single-use, expiring, owned and bound to the trip', async () => {
    const q = (await estimate(customer)).body.data.quote;
    assert.equal((await book(otherCustomer, q.id)).status, 404, "another customer's quote");
    let res = await book(customer, q.id, { vehicleType: 'car' });
    assert.equal(res.status, 422);
    assert.equal(res.body.errors[0].field, 'body.vehicleType');
    res = await book(customer, q.id, { pickup: { ...MALL_ROAD, latitude: MALL_ROAD.latitude + 0.001 } });
    assert.equal(res.body.errors[0].field, 'body.pickup');
    res = await book(customer, q.id, { destination: { ...SANJAULI, longitude: SANJAULI.longitude + 0.001 } });
    assert.equal(res.body.errors[0].field, 'body.destination');
    assert.equal((await book(customer, q.id, { totalFare: '1.00' })).status, 422, 'client fare rejected');
    assert.equal((await book(customer, '00000000-0000-4000-8000-000000000000')).status, 404);

    const stale = (await estimate(customer)).body.data.quote;
    await sequelize.query("UPDATE fare_quotes SET created_at = now() - interval '10 minutes', expires_at = now() - interval '1 minute' WHERE id = :id", {
      replacements: { id: stale.id },
    });
    res = await book(customer, stale.id);
    assert.equal(res.status, 410);
    assert.match(res.body.message, /expired/);

    res = await book(customer, q.id);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    bookedRide = res.body.data.ride;
    assert.equal(bookedRide.fare.estimatedFare, q.totalFare);
    assert.equal(bookedRide.fare.pricingVersion, q.pricingVersion);
    assert.deepEqual(bookedRide.fare.breakdown, q.fare);
    assert.equal(bookedRide.fare.finalFare, null);
    assert.ok((await FareQuote.findByPk(q.id)).consumedAt);

    assert.equal((await api('post', `/rides/${bookedRide.id}/cancel`, { token: tokenOf(customer), body: {} })).status, 200);
    res = await book(customer, q.id);
    assert.equal(res.status, 409);
    assert.match(res.body.message, /already been used/);

    const before = (await estimate(customer)).body.data.quote;
    await asAdmin('patch', `/pricing/${(await activeBike()).id}`, { minimumFare: 45 });
    res = await book(customer, before.id);
    assert.equal(res.status, 409);
    assert.match(res.body.message, /Pricing has changed/);
  });

  await t.test('two bookings racing for one quote: exactly one wins', async () => {
    const q = (await estimate(customer)).body.data.quote;
    const results = await Promise.all([book(customer, q.id), book(customer, q.id)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    assert.equal(await Ride.count({ where: { fareQuoteId: q.id } }), 1);
    const winner = results.find((r) => r.status === 201).body.data.ride;
    await api('post', `/rides/${winner.id}/cancel`, { token: tokenOf(customer), body: {} });
  });

  await t.test('booked fares are immutable; the final fare is set once at completion', async () => {
    const captain = await world.makeCaptain();
    const rider = await world.makeCustomer();
    const ride = (await world.requestRide(rider)).body.data.ride;
    const booked = ride.fare;
    assert.ok(booked.estimatedFare);

    const offer = (await api('get', '/rides/available', { token: captain.token() })).body.data.rides.find((r) => r.id === ride.id);
    assert.deepEqual([offer.estimatedFare, offer.currency], [booked.estimatedFare, 'INR']);

    await asAdmin('patch', `/pricing/${(await activeBike()).id}`, { baseFare: 99 });
    const after = (await api('get', `/rides/${ride.id}`, { token: tokenOf(rider) })).body.data.ride.fare;
    assert.deepEqual(after, booked, 'pricing changes never touch booked rides');
    await assert.rejects(
      sequelize.query('UPDATE rides SET estimated_fare = 1 WHERE id = :id', { replacements: { id: ride.id } }),
      /cannot be changed/,
    );

    const act = (action, body = {}) => api('post', `/rides/${ride.id}/${action}`, { token: captain.token(), body });
    assert.equal((await act('accept')).status, 200);
    assert.equal((await act('arrive')).status, 200);
    assert.equal((await act('start')).status, 200);
    let res = await act('complete', { finalFare: '1.00' });
    assert.equal(res.status, 422, 'captains cannot set the fare');
    res = await act('complete');
    assert.equal(res.status, 200);
    const done = res.body.data.ride.fare;
    assert.equal(done.finalFare, booked.estimatedFare, 'final fare = agreed quote');
    assert.equal(done.finalizationBasis, 'quote');
    assert.ok(done.finalizedAt);

    assert.equal((await act('complete')).status, 409, 'completion is not repeated');
    const again = (await api('get', `/rides/${ride.id}`, { token: tokenOf(rider) })).body.data.ride.fare;
    assert.deepEqual([again.finalFare, again.finalizedAt], [done.finalFare, done.finalizedAt], 'idempotent');
    await assert.rejects(
      sequelize.query('UPDATE rides SET final_fare = 1 WHERE id = :id', { replacements: { id: ride.id } }),
      /cannot be changed/,
    );
    const adminView = (await api('get', `/rides/${ride.id}`, { token: world.admin.tokens.accessToken })).body.data.ride;
    assert.equal(adminView.fare.finalFare, done.finalFare);
  });

  await t.test('responses never contain secrets', () => {
    assert.ok(h.assertNoSecrets() > 50);
  });
});
