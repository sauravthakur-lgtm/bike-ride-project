const test = require('node:test');
const assert = require('node:assert/strict');

const { toMinor, formatMinor, divideRoundHalfUp } = require('../../src/utils/money');
const { calculateFare, toFareBreakdown } = require('../../src/modules/pricing/fareCalculator');
const pricingSchemas = require('../../src/modules/pricing/pricing.validation');
const rideSchemas = require('../../src/modules/rides/ride.validation');
const { createGoogleRoutesProvider } = require('../../src/modules/locations/routing/google.provider');
const { routeProblem } = require('../../src/modules/locations/routing');

const RATES = { baseFare: '25.00', perKmRate: '8.00', perMinuteRate: '1.00', minimumFare: '40.00', hillMultiplier: '1.20', waitingChargePerMinute: '2.00' };
const fare = (inputs, rates = RATES) => calculateFare(rates, { distanceMeters: 12345, durationSeconds: 1234, ...inputs });

test('money helpers use integer paise', () => {
  assert.equal(toMinor('12.5'), 1250);
  assert.equal(toMinor('12.05'), 1205);
  assert.equal(toMinor(0.1 + 0.2), 30, 'float noise is removed at the boundary');
  assert.equal(toMinor('0'), 0);
  assert.equal(toMinor('-0.40'), -40);
  for (const bad of ['12.345', 'abc', '', '1e3']) assert.throws(() => toMinor(bad), TypeError, bad);
  assert.equal(formatMinor(1205), '12.05');
  assert.equal(formatMinor(-40), '-0.40');
  assert.equal(formatMinor(0), '0.00');
  assert.equal(divideRoundHalfUp(5, 10), 1, '0.5 rounds up');
  assert.equal(divideRoundHalfUp(4, 10), 0);
  assert.equal(divideRoundHalfUp(15, 10), 2);
  assert.throws(() => divideRoundHalfUp(-1, 10), TypeError);
});

test('base, distance and time fares', () => {
  const f = fare({});
  assert.equal(f.baseFare, 2500);
  assert.equal(f.distanceFare, 9876, '12.345 km × ₹8.00 = ₹98.76');
  assert.equal(f.timeFare, 2057, '1234 s = 20.5667 min × ₹1.00 = ₹20.5667 → ₹20.57');
  assert.equal(f.hillAdjustment, 0, 'no hill multiplier unless the route is a hill route');
  assert.equal(f.waitingCharge, 0);
  assert.equal(f.minimumFareAdjustment, 0);
  assert.equal(f.total, 14400, '₹144.33 rounds to ₹144');
  assert.equal(f.roundingAdjustment, -33);
});

test('hill multiplier applies once, to the trip fare only', () => {
  const f = fare({ hillRoute: true });
  assert.equal(f.hillAdjustment, 2887, '20% of ₹144.33 = ₹28.866 → ₹28.87');
  assert.equal(f.total, 17300, '₹173.20 → ₹173');
  const withWaiting = fare({ hillRoute: true, waitingMinutes: 5 });
  assert.equal(withWaiting.hillAdjustment, 2887, 'waiting time is not multiplied');
  assert.equal(withWaiting.waitingCharge, 1000);
  assert.equal(withWaiting.total, 18300);
  assert.equal(fare({ hillRoute: true }, { ...RATES, hillMultiplier: '1.00' }).hillAdjustment, 0);
});

test('minimum fare', () => {
  const short = fare({ distanceMeters: 500, durationSeconds: 60 });
  assert.deepEqual([short.distanceFare, short.timeFare], [400, 100]);
  assert.equal(short.minimumFareAdjustment, 1000, '₹30 trip topped up to ₹40');
  assert.equal(short.total, 4000);
  const hillShort = fare({ distanceMeters: 500, durationSeconds: 60, hillRoute: true });
  assert.equal(hillShort.hillAdjustment, 600);
  assert.equal(hillShort.minimumFareAdjustment, 400, 'minimum compares against the adjusted amount');
  assert.equal(hillShort.total, 4000);
});

test('rounding is half-up to a whole rupee, with no floating-point drift', () => {
  const flat = (baseFare) => calculateFare({ ...RATES, baseFare, perMinuteRate: 0, minimumFare: 0 }, { distanceMeters: 0, durationSeconds: 0 });
  assert.deepEqual([flat('144.50').total, flat('144.50').roundingAdjustment], [14500, 50]);
  assert.deepEqual([flat('144.49').total, flat('144.49').roundingAdjustment], [14400, -49]);
  const tiny = calculateFare({ ...RATES, baseFare: 0.1, perKmRate: 0.2, perMinuteRate: 0, minimumFare: 0 }, { distanceMeters: 1000, durationSeconds: 0 });
  assert.equal(tiny.baseFare + tiny.distanceFare, 30, '0.1 + 0.2 is exactly 30 paise');
  assert.equal(fare({}).total % 100, 0);
  // Deterministic: same inputs, same answer.
  assert.deepEqual(fare({ hillRoute: true }), fare({ hillRoute: true }));
});

test('invalid pricing or inputs are refused', () => {
  const bad = [
    [{ ...RATES, baseFare: '-1.00' }, {}],
    [{ ...RATES, perKmRate: '0.00' }, {}],
    [{ ...RATES, hillMultiplier: '0.90' }, {}],
    [{ ...RATES, hillMultiplier: '3.50' }, {}],
    [{ ...RATES, baseFare: '12.345' }, {}],
    [RATES, { distanceMeters: -1 }],
    [RATES, { durationSeconds: 1.5 }],
    [RATES, { waitingMinutes: -2 }],
  ];
  for (const [rates, inputs] of bad) assert.throws(() => fare(inputs, rates), TypeError, JSON.stringify({ rates, inputs }));
});

test('fare breakdown is decimal strings with the rates and inputs used', () => {
  const inputs = { distanceMeters: 12345, durationSeconds: 1234, hillRoute: true };
  const b = toFareBreakdown(RATES, inputs, calculateFare(RATES, inputs), 'INR');
  assert.equal(b.total, '173.00');
  assert.equal(b.hillAdjustment, '28.87');
  assert.equal(b.roundingAdjustment, '-0.20');
  assert.equal(b.rates.hillMultiplier, '1.20');
  assert.deepEqual(b.inputs, { distanceMeters: 12345, durationSeconds: 1234, hillRoute: true, waitingMinutes: 0 });
});

test('pricing configuration validation', () => {
  const ok = { vehicleType: 'Bike', baseFare: 25, perKmRate: 8, perMinuteRate: 1, minimumFare: 40 };
  const { value, error } = pricingSchemas.createPricing.validate(ok);
  assert.equal(error, undefined);
  assert.deepEqual([value.vehicleType, value.currency, value.hillMultiplier, value.waitingChargePerMinute, value.activate], ['bike', 'INR', 1, 0, false]);
  const invalid = {
    negative: { ...ok, baseFare: -1 },
    threeDecimals: { ...ok, perKmRate: 8.125 },
    zeroPerKm: { ...ok, perKmRate: 0 },
    hillBelowOne: { ...ok, hillMultiplier: 0.9 },
    hillTooHigh: { ...ok, hillMultiplier: 3.01 },
    unreasonable: { ...ok, perKmRate: 501 },
    numericString: { ...ok, baseFare: '25' },
    truck: { ...ok, vehicleType: 'truck' },
    currency: { ...ok, currency: 'USD' },
    missing: { vehicleType: 'bike', baseFare: 25 },
  };
  for (const [name, body] of Object.entries(invalid)) assert.ok(pricingSchemas.createPricing.validate(body).error, name);
  assert.ok(pricingSchemas.updatePricing.validate({}).error, 'update needs a change');
  assert.ok(pricingSchemas.updatePricing.validate({ vehicleType: 'car' }).error, 'identity cannot change');
  assert.equal(pricingSchemas.updatePricing.validate({ perKmRate: 9.5 }).error, undefined);
});

test('clients cannot send fares, distances or durations', () => {
  const place = { latitude: 31.1, longitude: 77.17, address: 'Somewhere' };
  const ride = { vehicleType: 'bike', pickup: place, destination: { ...place, latitude: 31.12 }, quoteId: '4d6c1b9e-2f7a-4c1e-9b1a-2a5f0c3d7e81' };
  assert.equal(rideSchemas.createRide.validate(ride).error, undefined);
  assert.ok(rideSchemas.createRide.validate({ ...ride, quoteId: undefined }).error, 'quote required');
  for (const key of rideSchemas.SERVER_ONLY) {
    assert.match(rideSchemas.createRide.validate({ ...ride, [key]: 1 }).error?.message ?? '', /calculated by the server/, key);
    assert.ok(rideSchemas.estimateFare.validate({ ...ride, quoteId: undefined, [key]: 1 }).error, `estimate ${key}`);
    assert.ok(rideSchemas.transition.validate({ [key]: 1 }).error, `transition ${key}`);
  }
  assert.ok(rideSchemas.estimateFare.validate({ vehicleType: 'truck', pickup: place, destination: place }).error);
  assert.equal(rideSchemas.estimateFare.validate({ vehicleType: 'scooty', pickup: { latitude: 31.1, longitude: 77.17 }, destination: place }).error, undefined, 'address optional for estimates');
});

function google(overrides = {}) {
  const calls = [];
  const reply = overrides.reply ?? (() => new Response(JSON.stringify({ routes: [{ distanceMeters: 4321, duration: '612s' }] }), { status: 200 }));
  const provider = createGoogleRoutesProvider({
    apiKey: 'test-key',
    url: 'https://routes.test/directions/v2:computeRoutes',
    timeoutMs: 30,
    ...overrides,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return reply(init);
    },
  });
  return { provider, calls };
}
const A = { latitude: 31.1048, longitude: 77.1734 };
const B = { latitude: 31.1065, longitude: 77.198 };

test('Google Routes adapter: request shape and parsing', async () => {
  const { provider, calls } = google();
  assert.deepEqual(await provider.route({ origin: A, destination: B, vehicleType: 'bike' }), { distanceMeters: 4321, durationSeconds: 612 });
  const [{ url, init }] = calls;
  assert.equal(url, 'https://routes.test/directions/v2:computeRoutes');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['X-Goog-Api-Key'], 'test-key');
  assert.equal(init.headers['X-Goog-FieldMask'], 'routes.distanceMeters,routes.duration');
  assert.deepEqual(JSON.parse(init.body), {
    origin: { location: { latLng: A } },
    destination: { location: { latLng: B } },
    travelMode: 'TWO_WHEELER',
  });
  await provider.route({ origin: A, destination: B, vehicleType: 'car' });
  assert.equal(JSON.parse(calls[1].init.body).travelMode, 'DRIVE');
  const noTwoWheeler = google({ twoWheeler: false });
  await noTwoWheeler.provider.route({ origin: A, destination: B, vehicleType: 'scooty' });
  assert.equal(JSON.parse(noTwoWheeler.calls[0].init.body).travelMode, 'DRIVE');
  const fractional = google({ reply: () => new Response(JSON.stringify({ routes: [{ distanceMeters: 10, duration: '3.5s' }] })) });
  assert.equal((await fractional.provider.route({ origin: A, destination: B, vehicleType: 'car' })).durationSeconds, 4);
  assert.equal(google({ apiKey: '' }).provider.isAvailable(), false);
});

test('Google Routes adapter: failures are typed errors, never guesses', async () => {
  const cases = {
    no_route: () => new Response('{}', { status: 200 }),
    invalid_response: () => new Response(JSON.stringify({ routes: [{ distanceMeters: 10, duration: 'ten minutes' }] })),
    http_403: () => new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }), { status: 403 }),
    http_500: () => new Response('oops', { status: 500 }),
    network_error: () => {
      throw new TypeError('fetch failed');
    },
    timeout: (init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
  };
  for (const [code, reply] of Object.entries(cases)) {
    const { provider } = google({ reply });
    await assert.rejects(provider.route({ origin: A, destination: B, vehicleType: 'bike' }), { name: 'RoutingError', code }, code);
  }
  const emptyList = google({ reply: () => new Response(JSON.stringify({ routes: [] })) });
  await assert.rejects(emptyList.provider.route({ origin: A, destination: B, vehicleType: 'bike' }), { code: 'no_route' });
  const noKey = google({ apiKey: '' });
  await assert.rejects(noKey.provider.route({ origin: A, destination: B, vehicleType: 'bike' }), { code: 'not_configured' });
  assert.equal(noKey.calls.length, 0);
});

test('provider answers are sanity-checked', () => {
  assert.equal(routeProblem({ distanceMeters: 3000, durationSeconds: 400 }, A, B), null);
  assert.match(routeProblem({ distanceMeters: 0, durationSeconds: 400 }, A, B), /distance/);
  assert.match(routeProblem({ distanceMeters: 3000, durationSeconds: 0 }, A, B), /duration/);
  assert.match(routeProblem({ distanceMeters: 1000, durationSeconds: 400 }, A, B), /straight line/, 'shorter than 2.3 km straight line');
  assert.match(routeProblem({ distanceMeters: 3000, durationSeconds: 10 }, A, B), /speed/);
  assert.match(routeProblem({ distanceMeters: 3000.5, durationSeconds: 400 }, A, B), /integer/);
  assert.match(routeProblem(null, A, B), /integer/);
});
