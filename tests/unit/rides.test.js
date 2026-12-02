const test = require('node:test');
const assert = require('node:assert/strict');

const { checkTransition, TRANSITIONS, RIDE_STATUSES, TERMINAL_STATUSES } = require('../../src/modules/rides/rideStatus');
const { isVehicleEligibleForRides } = require('../../src/modules/vehicles/vehicleTypes');
const { generateRideReference, canAccess } = require('../../src/modules/rides/ride.service');
const { toRideView } = require('../../src/modules/rides/ride.serializer');
const rideSchemas = require('../../src/modules/rides/ride.validation');
const adminSchemas = require('../../src/modules/admin/admin.validation');

test('ride transitions follow the lifecycle', () => {
  const allowed = [
    ['accept', 'captain', 'searching'],
    ['arrive', 'captain', 'accepted'],
    ['start', 'captain', 'arriving'],
    ['complete', 'captain', 'in_progress'],
    ['complete', 'admin', 'in_progress'],
    ['cancel', 'customer', 'searching'],
    ['cancel', 'customer', 'arriving'],
    ['cancel', 'captain', 'accepted'],
    ['cancel', 'admin', 'in_progress'],
    ['cancel', 'system', 'searching'],
  ];
  for (const [action, role, from] of allowed) assert.equal(checkTransition(action, role, from), 'allowed', `${role} ${action} from ${from}`);

  const invalidState = [
    ['start', 'captain', 'accepted'], // must arrive first
    ['complete', 'captain', 'arriving'],
    ['accept', 'captain', 'cancelled'],
    ['accept', 'captain', 'accepted'],
    ['cancel', 'customer', 'in_progress'],
    ['cancel', 'captain', 'in_progress'],
    ['cancel', 'captain', 'searching'],
  ];
  for (const [action, role, from] of invalidState) assert.equal(checkTransition(action, role, from), 'invalid_state', `${role} ${action} from ${from}`);

  for (const [action, role] of [['start', 'customer'], ['accept', 'customer'], ['accept', 'admin'], ['arrive', 'admin'], ['complete', 'customer'], ['fly', 'admin']]) {
    assert.equal(checkTransition(action, role, 'searching'), 'forbidden_actor', `${role} ${action}`);
  }

  // Terminal states never move, for any action or actor.
  for (const status of TERMINAL_STATUSES) {
    for (const [action, rule] of Object.entries(TRANSITIONS)) {
      for (const role of Object.keys(rule.from)) assert.notEqual(checkTransition(action, role, status), 'allowed', `${role} ${action} from ${status}`);
    }
  }
  assert.ok(Object.values(TRANSITIONS).every((t) => RIDE_STATUSES.includes(t.to)));
});

test('vehicle eligibility needs verification, commercial approval, insurance and permit', () => {
  const today = '2026-12-02';
  const ok = { isActive: true, verificationStatus: 'verified', isCommercialApproved: true, insuranceExpiry: '2027-01-01', permitExpiry: '2026-12-02' };
  assert.equal(isVehicleEligibleForRides(ok, today), true, 'valid through today');
  for (const [field, value] of [
    ['isActive', false],
    ['verificationStatus', 'pending'],
    ['isCommercialApproved', false],
    ['insuranceExpiry', '2026-12-01'],
    ['permitExpiry', null],
    ['insuranceExpiry', null],
  ]) {
    assert.equal(isVehicleEligibleForRides({ ...ok, [field]: value }, today), false, `${field}=${value}`);
  }
  assert.equal(isVehicleEligibleForRides(null, today), false);
});

test('ride references are random, readable and unambiguous', () => {
  const refs = Array.from({ length: 1000 }, generateRideReference);
  assert.ok(refs.every((r) => /^PR-[A-HJ-NP-Z2-9]{8}$/.test(r)), refs.find((r) => !/^PR-[A-HJ-NP-Z2-9]{8}$/.test(r)));
  assert.equal(new Set(refs).size, refs.length);
});

test('ride access: owner customer, assigned captain or admin only', () => {
  const ride = { customerId: 'cust-1', captainId: 'cap-1' };
  assert.equal(canAccess({ role: 'customer', id: 'cust-1' }, ride), true);
  assert.equal(canAccess({ role: 'customer', id: 'cust-2' }, ride), false);
  assert.equal(canAccess({ role: 'captain', id: 'u', captainProfile: { id: 'cap-1' } }, ride), true);
  assert.equal(canAccess({ role: 'captain', id: 'u', captainProfile: { id: 'cap-2' } }, ride), false);
  assert.equal(canAccess({ role: 'captain', id: 'u', captainProfile: { id: 'cap-1' } }, { ...ride, captainId: null }), false);
  assert.equal(canAccess({ role: 'admin', id: 'a' }, ride), true);
});

test('ride views reveal only what each role needs', () => {
  const ride = {
    id: 'r1',
    reference: 'PR-ABCDEFGH',
    status: 'accepted',
    vehicleType: 'bike',
    pickupLocation: { type: 'Point', coordinates: [77.1734, 31.1048] },
    pickupAddress: 'The Mall',
    destinationLocation: { type: 'Point', coordinates: [77.198, 31.1065] },
    destinationAddress: 'Sanjauli',
    requestedAt: new Date(),
    customerId: 'cust-1',
    captainId: 'cap-1',
    customer: { fullName: 'Asha Thakur', phone: '+919816000001' },
    captain: { user: { fullName: 'Vikram Negi', phone: '+919816000002' } },
    vehicle: { type: 'bike', make: 'Hero', model: 'Splendor', color: 'Red', registrationNumber: 'HP01AB1234' },
  };
  const customerView = toRideView(ride, 'customer');
  assert.deepEqual(customerView.pickup, { latitude: 31.1048, longitude: 77.1734, address: 'The Mall' });
  assert.equal(customerView.captain.fullName, 'Vikram Negi');
  assert.equal(customerView.customer, undefined);
  const captainView = toRideView(ride, 'captain');
  assert.deepEqual(captainView.customer, { fullName: 'Asha Thakur' });
  assert.equal(captainView.captain, undefined);
  const adminView = toRideView(ride, 'admin');
  assert.equal(adminView.customerId, 'cust-1');
  for (const view of [customerView, captainView, adminView]) assert.ok(!JSON.stringify(view).includes('+91'), 'no phone numbers');
});

test('ride request validation', () => {
  const place = (lat, lon) => ({ latitude: lat, longitude: lon, address: 'Somewhere' });
  const body = { vehicleType: 'Bike', pickup: place(31.1, 77.17), destination: place(31.11, 77.2), quoteId: '4d6c1b9e-2f7a-4c1e-9b1a-2a5f0c3d7e81' };
  const { value, error } = rideSchemas.createRide.validate({ ...body, status: 'completed', customerId: 'x' }, { stripUnknown: true });
  assert.equal(error, undefined);
  assert.equal(value.vehicleType, 'bike');
  assert.equal(value.status, undefined);
  assert.equal(value.customerId, undefined);
  for (const bad of [
    { ...body, vehicleType: 'truck' },
    { ...body, pickup: place(91, 77) },
    { ...body, destination: place(31, 181) },
    { ...body, pickup: place('31.1', 77.17) },
    { ...body, pickup: { latitude: 31.1, longitude: 77.17 } },
    { ...body, destination: undefined },
  ]) {
    assert.ok(rideSchemas.createRide.validate(bad).error, JSON.stringify(bad));
  }
});

test('service zone geometry validation', () => {
  const square = [[[77.1, 31.05], [77.25, 31.05], [77.25, 31.15], [77.1, 31.15], [77.1, 31.05]]];
  assert.equal(adminSchemas.createZone.validate({ name: 'Shimla', boundary: { type: 'Polygon', coordinates: square } }).error, undefined);
  assert.equal(adminSchemas.createZone.validate({ name: 'Shimla', boundary: { type: 'MultiPolygon', coordinates: [square] } }).error, undefined);
  for (const boundary of [
    { type: 'Point', coordinates: [77.1, 31.1] },
    { type: 'Polygon', coordinates: [[[77.1, 31.05], [77.25, 31.05], [77.1, 31.05]]] }, // too few positions
    { type: 'Polygon', coordinates: [[[31.05, 200], [77.25, 31.05], [77.25, 31.15], [31.05, 200]]] },
    { type: 'Polygon' },
  ]) {
    assert.ok(adminSchemas.createZone.validate({ name: 'Bad', boundary }).error, JSON.stringify(boundary));
  }
  const vehicle = adminSchemas.approveVehicle;
  assert.ok(vehicle.validate({ insuranceExpiry: '2030-01-01', commercialApproved: true }).error, 'permit required for commercial');
  assert.equal(vehicle.validate({ insuranceExpiry: '2030-01-01' }).error, undefined);
  assert.ok(vehicle.validate({ insuranceExpiry: '2020-01-01' }).error, 'expired insurance');
});
