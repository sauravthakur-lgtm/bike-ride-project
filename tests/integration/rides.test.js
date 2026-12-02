// Runs against pahadiride_test_db only (npm run test:integration sets NODE_ENV=test).
// Ride booking is enabled for this suite only; the fixtures (zones, vehicles, permits) are test data.
process.env.RIDE_BOOKING_ENABLED = 'true';
process.env.RIDE_RATE_LIMIT_MAX_REQUESTS = '100000';
const h = require('./helpers');

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { io: connectClient } = require('socket.io-client');

const env = require('../../src/config/env');
const { sequelize, User, CaptainProfile, Ride, RideStatusEvent } = require('../../src/database/models');
const { setOtpProvider } = require('../../src/modules/auth/otpProviders');
const { initSocket } = require('../../src/sockets/socket');
const { createAdmin } = require('../../src/modules/admin/adminAccount.service'); // bootstrap checks
const { sweepPresence } = require('../../src/modules/captains/captainAvailability.service');
const { expireUnmatchedRides } = require('../../src/modules/rides/ride.service');

const { api, newMobile, signIn, post } = h;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const { square, SHIMLA_ZONE, MANALI_ZONE, MALL_ROAD, SANJAULI, NEAR_MALL, MANALI, DELHI, ADMIN_PASSWORD, createRideWorld } = require('./fixtures');

test('ride booking and lifecycle foundation', async (t) => {
  h.assertTestDatabase();
  await h.truncateAll();
  setOtpProvider(h.mockProvider);

  const server = http.createServer(h.app);
  const io = initSocket(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const sockets = [];
  t.after(async () => {
    for (const s of sockets) s.close();
    await new Promise((resolve) => io.close(resolve));
    setOtpProvider(null);
    await h.truncateAll();
    await sequelize.close();
  });

  // ---------- fixtures ----------
  const { admin, adminMobile, asAdmin, makeCaptain, makeCustomer, requestRide } = await createRideWorld();

  // ---------- 1. admin ----------
  await t.test('admin endpoints need an admin; there is no public admin registration', async () => {
    const customer = await makeCustomer();
    const captain = await makeCaptain({ approve: false, vehicleType: null, online: false });
    assert.equal((await api('get', '/admin/captains')).status, 401);
    assert.equal((await api('get', '/admin/captains', { token: customer.tokens.accessToken })).status, 403);
    assert.equal((await api('get', '/admin/captains', { token: captain.token() })).status, 403);
    assert.equal((await api('post', '/auth/admin/register', { body: { fullName: 'X', mobile: newMobile(), password: 'x' } })).status, 404);
    assert.equal((await post('/customer/login', { mobile: adminMobile, password: ADMIN_PASSWORD })).status, 401, 'admin creds do not work elsewhere');
    assert.equal((await post('/admin/login', { mobile: adminMobile, password: 'wrong-pass-2026' })).status, 401);
    assert.equal(await h.requestOtp('customer', adminMobile), undefined, 'no OTP for admin numbers');
    const me = await api('get', '/auth/admin/me', { token: admin.tokens.accessToken });
    assert.equal(me.status, 200);
    assert.equal(me.body.data.user.role, 'admin');
    await assert.rejects(createAdmin({ fullName: 'Dup', mobile: adminMobile, password: ADMIN_PASSWORD }), /already exists/);
    await assert.rejects(createAdmin({ fullName: 'Weak', mobile: newMobile(), password: 'shortpass1' }), /12 characters/);
  });

  await t.test('admin bootstrap script reads the password from stdin, never argv', () => {
    const mobile = newMobile();
    const run = spawnSync(process.execPath, ['scripts/admin.js', 'create', '--name', 'Script Admin', '--mobile', mobile], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, NODE_ENV: 'test' },
      input: 'script-admin-pass-1\n',
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Admin created/);
    assert.ok(!run.stdout.includes('script-admin-pass-1'));
  });

  // ---------- 2. captain review ----------
  await t.test('captain approval and rejection are recorded with reviewer and time', async () => {
    const pending = await makeCaptain({ approve: false, vehicleType: null, online: false });
    const list = await asAdmin('get', '/captains');
    assert.equal(list.status, 200);
    const entry = list.body.data.captains.find((c) => c.id === pending.captainId);
    assert.ok(entry, 'pending captain listed');
    assert.equal(entry.verificationStatus, 'pending');
    assert.equal(entry.user.mobile, pending.mobile);

    const noLicence = await makeCaptain({ approve: false, vehicleType: null, online: false, withLicence: false });
    assert.equal((await asAdmin('post', `/captains/${noLicence.captainId}/approve`)).status, 422);

    assert.equal((await asAdmin('post', `/captains/${pending.captainId}/reject`, {})).status, 422, 'reason required');
    const rejected = await asAdmin('post', `/captains/${pending.captainId}/reject`, { reason: 'Licence photo unreadable' });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.data.captain.verificationStatus, 'rejected');
    assert.equal(rejected.body.data.captain.reviewedBy, admin.user.id);
    assert.ok(rejected.body.data.captain.reviewedAt);
    assert.equal(rejected.body.data.captain.rejectionReason, 'Licence photo unreadable');

    const approved = await asAdmin('post', `/captains/${pending.captainId}/approve`);
    assert.equal(approved.status, 200);
    assert.equal(approved.body.data.captain.verificationStatus, 'verified');
    assert.equal(approved.body.data.captain.rejectionReason, null);
    assert.equal((await asAdmin('post', `/captains/${pending.captainId}/approve`)).status, 409, 'already approved');
    assert.equal((await asAdmin('post', `/captains/${pending.captainId}/reject`, { reason: 'Too late' })).status, 409);
    assert.equal((await asAdmin('get', '/captains/00000000-0000-4000-8000-000000000000')).status, 404);

    const detail = await asAdmin('get', `/captains/${pending.captainId}`);
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.data.captain.vehicles, []);
  });

  // ---------- 3. service zones ----------
  await t.test('admins manage service zones; geometry is validated', async () => {
    const created = await asAdmin('post', '/service-zones', { name: 'Shimla core', boundary: SHIMLA_ZONE, isActive: true });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.zone.boundary.type, 'MultiPolygon');
    const manali = await asAdmin('post', '/service-zones', { name: 'Manali', boundary: MANALI_ZONE });
    assert.equal(manali.body.data.zone.isActive, false, 'zones start inactive');
    assert.equal((await asAdmin('post', '/service-zones', { name: 'Shimla core', boundary: SHIMLA_ZONE })).status, 409);
    assert.equal((await asAdmin('post', '/service-zones', { name: 'Delhi', boundary: square(77.1, 28.5, 77.3, 28.7) })).status, 422, 'outside HP');
    const bowtie = { type: 'Polygon', coordinates: [[[77.1, 31.05], [77.2, 31.15], [77.2, 31.05], [77.1, 31.15], [77.1, 31.05]]] };
    const invalid = await asAdmin('post', '/service-zones', { name: 'Bowtie', boundary: bowtie });
    assert.equal(invalid.status, 422);
    assert.match(invalid.body.errors[0].message, /not a valid polygon/);
    assert.equal((await asAdmin('get', '/service-zones')).body.data.zones.length, 2);
  });

  // ---------- 4. online / offline ----------
  await t.test('only approved captains with an eligible vehicle in a service zone can go online', async () => {
    const unapproved = await makeCaptain({ approve: false, online: false });
    let res = await api('post', '/captains/me/online', { token: unapproved.token(), body: NEAR_MALL });
    assert.equal(res.status, 403);
    assert.equal(res.body.message, 'Captain account is not approved');

    const noVehicle = await makeCaptain({ vehicleType: null, online: false });
    assert.equal((await api('post', '/captains/me/online', { token: noVehicle.token(), body: NEAR_MALL })).status, 409);

    const privateVehicle = await makeCaptain({ commercial: false, online: false });
    res = await api('post', '/captains/me/online', { token: privateVehicle.token(), body: NEAR_MALL });
    assert.equal(res.status, 409, 'vehicle not commercially approved');

    const ready = await makeCaptain({ online: false });
    assert.equal((await api('post', '/captains/me/online', { token: ready.token(), body: MANALI })).status, 422, 'inactive zone');
    assert.equal((await api('post', '/captains/me/online', { token: ready.token(), body: { latitude: 91, longitude: 77 } })).status, 422);
    res = await api('post', '/captains/me/online', { token: ready.token(), body: NEAR_MALL });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.availability.isOnline, true);
    assert.equal((await api('get', '/captains/me/availability', { token: ready.token() })).body.data.availability.isOnline, true);
    res = await api('post', '/captains/me/offline', { token: ready.token() });
    assert.equal(res.body.data.availability.isOnline, false);
    assert.equal((await api('get', '/rides/available', { token: ready.token() })).status, 409, 'offline captains see no requests');
    const customer = await makeCustomer();
    assert.equal((await api('post', '/captains/me/online', { token: customer.tokens.accessToken, body: NEAR_MALL })).status, 403);
  });

  // ---------- 5. ride requests ----------
  let customer;
  let ride;
  await t.test('customers request rides inside active zones only', async () => {
    customer = await makeCustomer();
    const res = await requestRide(customer, { status: 'completed', customerId: admin.user.id, vehicleType: 'Bike' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    ride = res.body.data.ride;
    assert.equal(ride.status, 'searching', 'status set by the server');
    assert.match(ride.reference, /^PR-[A-Z2-9]{8}$/);
    assert.equal(ride.vehicleType, 'bike');
    assert.deepEqual(ride.pickup, MALL_ROAD);
    assert.equal((await Ride.findByPk(ride.id)).customerId, customer.user.id, 'customer from the token');
    assert.equal(await RideStatusEvent.count({ where: { rideId: ride.id } }), 1);

    assert.equal((await requestRide(customer)).status, 409, 'one active ride per customer');

    const other = await makeCustomer();
    const outside = await requestRide(other, { destination: DELHI });
    assert.equal(outside.status, 422);
    assert.equal(outside.body.errors[0].field, 'body.destination');
    const inactive = await requestRide(other, { pickup: MANALI, destination: { ...MANALI, latitude: 32.25 } });
    assert.equal(inactive.status, 422, 'inactive zone is not serviceable');
    assert.equal((await requestRide(other, { destination: { ...MALL_ROAD, address: 'Next door' } })).status, 422, 'too close');
    assert.equal((await requestRide(other, { pickup: { ...MALL_ROAD, latitude: 95 } })).status, 422);
    assert.equal((await requestRide(other, { vehicleType: 'truck' })).status, 422);
    const captain = await makeCaptain({ online: false });
    assert.equal((await api('post', '/rides', { token: captain.token(), body: { vehicleType: 'bike', pickup: MALL_ROAD, destination: SANJAULI } })).status, 403);
  });

  // ---------- 6. accepting ----------
  let captainA;
  let captainB;
  await t.test('captains see eligible requests without customer details', async () => {
    captainA = await makeCaptain();
    captainB = await makeCaptain();
    const carCaptain = await makeCaptain({ vehicleType: 'car' });
    const list = await api('get', '/rides/available', { token: captainA.token() });
    assert.equal(list.status, 200);
    const offer = list.body.data.rides.find((r) => r.id === ride.id);
    assert.ok(offer, 'ride offered to a nearby bike captain');
    assert.ok(offer.distanceToPickupMeters > 0 && offer.tripDistanceMeters > 2000);
    assert.equal(offer.customer, undefined);
    const carList = await api('get', '/rides/available', { token: carCaptain.token() });
    assert.ok(!carList.body.data.rides.some((r) => r.id === ride.id), 'car captains do not see bike rides');
    const unapproved = await makeCaptain({ approve: false, online: false });
    assert.equal((await api('get', '/rides/available', { token: unapproved.token() })).status, 403);
    assert.equal((await api('post', `/rides/${ride.id}/accept`, { token: unapproved.token(), body: {} })).status, 403);
    assert.equal((await api('post', `/rides/${ride.id}/accept`, { token: carCaptain.token(), body: {} })).status, 409, 'no bike');
    assert.equal(
      (await api('post', `/rides/${ride.id}/accept`, { token: captainB.token(), body: { vehicleId: captainA.vehicleId } })).status,
      422,
      "cannot use another captain's vehicle",
    );
  });

  await t.test('concurrent acceptance: exactly one captain wins', async () => {
    const results = await Promise.all([captainA, captainB].map((c) => api('post', `/rides/${ride.id}/accept`, { token: c.token(), body: {} })));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 409], JSON.stringify(results.map((r) => r.body.message)));
    const winner = results[0].status === 200 ? captainA : captainB;
    if (winner !== captainA) [captainA, captainB] = [captainB, captainA];
    const stored = await Ride.findByPk(ride.id);
    assert.equal(stored.status, 'accepted');
    assert.equal(stored.captainId, captainA.captainId);
    assert.equal(stored.vehicleId, captainA.vehicleId);
    assert.equal((await api('post', `/rides/${ride.id}/accept`, { token: captainB.token(), body: {} })).status, 409, 'duplicate acceptance');
    assert.equal((await api('post', `/rides/${ride.id}/accept`, { token: captainA.token(), body: {} })).status, 409);
    const view = await api('get', `/rides/${ride.id}`, { token: customer.tokens.accessToken });
    assert.equal(view.body.data.ride.captain.vehicle.registrationNumber.startsWith('HP01AB'), true);
  });

  await t.test('a captain cannot hold two active rides', async () => {
    const second = await makeCustomer();
    const r2 = (await requestRide(second)).body.data.ride;
    const res = await api('post', `/rides/${r2.id}/accept`, { token: captainA.token(), body: {} });
    assert.equal(res.status, 409);
    assert.equal(res.body.message, 'You already have an active ride');
    assert.equal((await api('post', `/rides/${r2.id}/cancel`, { token: second.tokens.accessToken, body: {} })).status, 200);
    assert.equal((await api('post', `/rides/${r2.id}/accept`, { token: captainB.token(), body: {} })).status, 409, 'cancelled rides cannot be accepted');
  });

  // ---------- 7. access ----------
  await t.test('only the customer, the assigned captain and admins can see a ride', async () => {
    const stranger = await makeCustomer();
    assert.equal((await api('get', `/rides/${ride.id}`, { token: stranger.tokens.accessToken })).status, 404);
    assert.equal((await api('get', `/rides/${ride.id}`, { token: captainB.token() })).status, 404);
    const asCaptain = await api('get', `/rides/${ride.id}`, { token: captainA.token() });
    assert.equal(asCaptain.status, 200);
    assert.deepEqual(asCaptain.body.data.ride.customer, { fullName: 'Test Customer' });
    const asAdminView = await api('get', `/rides/${ride.id}`, { token: admin.tokens.accessToken });
    assert.equal(asAdminView.status, 200);
    assert.equal(asAdminView.body.data.ride.statusHistory.length, 2);
    const mine = await api('get', '/rides', { token: stranger.tokens.accessToken });
    assert.deepEqual(mine.body.data.rides, []);
    const own = await api('get', '/rides', { token: customer.tokens.accessToken });
    assert.deepEqual(own.body.data.rides.map((r) => r.id), [ride.id]);
    assert.equal((await api('get', '/rides/not-a-uuid', { token: customer.tokens.accessToken })).status, 422);
  });

  // ---------- 8. lifecycle ----------
  await t.test('status transitions are validated and persisted', async () => {
    const act = (who, action, body = {}) => api('post', `/rides/${ride.id}/${action}`, { token: who, body });
    let res = await act(captainA.token(), 'start');
    assert.equal(res.status, 409, 'must arrive before starting');
    assert.equal((await act(customer.tokens.accessToken, 'arrive')).status, 403, 'customers cannot drive the lifecycle');
    assert.equal((await act(captainB.token(), 'arrive')).status, 404, 'other captains cannot touch it');
    res = await act(captainA.token(), 'arrive');
    assert.equal(res.status, 200);
    assert.ok(res.body.data.ride.arrivingAt);
    res = await act(captainA.token(), 'start');
    assert.equal(res.body.data.ride.status, 'in_progress');
    assert.equal((await act(customer.tokens.accessToken, 'cancel')).status, 409, 'cannot cancel a trip in progress');
    assert.equal((await act(admin.tokens.accessToken, 'complete')).status, 422, 'admins must give a reason');
    res = await act(captainA.token(), 'complete');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.ride.status, 'completed');
    assert.ok(res.body.data.ride.completedAt);

    for (const [who, action] of [[captainA.token(), 'start'], [captainA.token(), 'complete'], [customer.tokens.accessToken, 'cancel']]) {
      assert.equal((await act(who, action)).status, 409, `completed ride: ${action}`);
    }
    assert.equal((await act(admin.tokens.accessToken, 'cancel', { reason: 'Test' })).status, 409);
    const events = await RideStatusEvent.findAll({ where: { rideId: ride.id }, order: [['createdAt', 'ASC']] });
    assert.deepEqual(events.map((e) => e.toStatus), ['searching', 'accepted', 'arriving', 'in_progress', 'completed']);
  });

  await t.test('cancellation rules and audit', async () => {
    const c = await makeCustomer();
    let r = (await requestRide(c)).body.data.ride;
    assert.equal((await api('post', `/rides/${r.id}/accept`, { token: captainA.token(), body: {} })).status, 200);
    let res = await api('post', `/rides/${r.id}/cancel`, { token: captainA.token(), body: {} });
    assert.equal(res.status, 422, 'captains must give a reason');
    res = await api('post', `/rides/${r.id}/cancel`, { token: captainA.token(), body: { reason: 'Vehicle breakdown' } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.ride.cancellation, { by: 'captain', reason: 'Vehicle breakdown' });
    assert.equal((await api('post', `/rides/${r.id}/accept`, { token: captainB.token(), body: {} })).status, 409);

    r = (await requestRide(c)).body.data.ride;
    res = await api('post', `/rides/${r.id}/cancel`, { token: c.tokens.accessToken, body: { reason: 'Changed plans' } });
    assert.equal(res.body.data.ride.cancellation.by, 'customer');

    r = (await requestRide(c)).body.data.ride;
    await api('post', `/rides/${r.id}/accept`, { token: captainA.token(), body: {} });
    await api('post', `/rides/${r.id}/arrive`, { token: captainA.token() });
    await api('post', `/rides/${r.id}/start`, { token: captainA.token() });
    res = await api('post', `/rides/${r.id}/cancel`, { token: admin.tokens.accessToken, body: { reason: 'Safety complaint' } });
    assert.equal(res.status, 200);
    const last = await RideStatusEvent.findOne({ where: { rideId: r.id, toStatus: 'cancelled' } });
    assert.equal(last.actorRole, 'admin');
    assert.equal(last.actorUserId, admin.user.id);
    assert.equal(last.reason, 'Safety complaint');
    const stored = await Ride.findByPk(r.id);
    assert.equal(stored.cancelledBy, 'admin');
    assert.equal(stored.cancelledByUserId, admin.user.id);
  });

  // ---------- 9. sockets ----------
  await t.test('ride notifications reach only the customer, assigned captain and admins', async () => {
    function connect(token) {
      return new Promise((resolve, reject) => {
        const s = connectClient(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
        sockets.push(s);
        s.once('connect', () => resolve(s));
        s.once('connect_error', reject);
      });
    }
    const c1 = await makeCustomer();
    const c2 = await makeCustomer();
    const listeners = {
      c1: await connect(c1.tokens.accessToken),
      c2: await connect(c2.tokens.accessToken),
      capA: await connect(captainA.token()),
      capB: await connect(captainB.token()),
      admin: await connect(admin.tokens.accessToken),
    };
    const got = Object.fromEntries(Object.keys(listeners).map((k) => [k, []]));
    for (const [name, s] of Object.entries(listeners)) {
      for (const event of ['ride:requested', 'ride:accepted', 'ride:status:updated', 'ride:cancelled']) {
        s.on(event, (p) => got[name].push(`${event}:${p.status}`));
      }
    }
    const r = (await requestRide(c1)).body.data.ride;
    await api('post', `/rides/${r.id}/accept`, { token: captainA.token(), body: {} });
    await api('post', `/rides/${r.id}/arrive`, { token: captainA.token() });
    await api('post', `/rides/${r.id}/cancel`, { token: c1.tokens.accessToken, body: { reason: 'Took a bus' } });
    await wait(300);
    const all = ['ride:requested:searching', 'ride:accepted:accepted', 'ride:status:updated:arriving', 'ride:cancelled:cancelled'];
    assert.deepEqual(got.c1, all);
    assert.deepEqual(got.admin, all);
    assert.deepEqual(got.capA, all.slice(1), 'captain hears from acceptance on');
    assert.deepEqual(got.capB, [], 'other captains hear nothing');
    assert.deepEqual(got.c2, [], 'other customers hear nothing');
    for (const s of Object.values(listeners)) s.close();
  });

  // ---------- 10. presence and maintenance ----------
  await t.test('presence: disconnected captains go offline after the grace period, not during an active ride', async () => {
    const idle = await makeCaptain();
    const connected = await makeCaptain();
    const busy = await makeCaptain();
    const disabled = await makeCaptain();
    const c = await makeCustomer();
    const r = (await requestRide(c)).body.data.ride;
    assert.equal((await api('post', `/rides/${r.id}/accept`, { token: busy.token(), body: {} })).status, 200);
    await sequelize.query("UPDATE captain_profiles SET last_seen_at = now() - interval '1 hour' WHERE id IN (:ids)", {
      replacements: { ids: [idle.captainId, connected.captainId, busy.captainId] },
    });
    await User.update({ isActive: false }, { where: { id: disabled.userId } });

    const result = await sweepPresence({ connectedUserIds: [connected.userId] });
    assert.ok(result.wentOfflineStale >= 1 && result.wentOfflineBlocked >= 1);
    const online = async (cap) => (await CaptainProfile.findByPk(cap.captainId)).isOnline;
    assert.equal(await online(idle), false, 'disconnected beyond grace: offline');
    assert.equal(await online(connected), true, 'live socket: stays online');
    assert.equal(await online(busy), true, 'active ride: stays online');
    assert.equal(await online(disabled), false, 'disabled account: offline');
    await User.update({ isActive: true }, { where: { id: disabled.userId } });
    await api('post', `/rides/${r.id}/cancel`, { token: admin.tokens.accessToken, body: { reason: 'Test cleanup' } });
  });

  await t.test('suspending a captain takes them offline and signs them out', async () => {
    const cap = await makeCaptain();
    const res = await asAdmin('post', `/captains/${cap.captainId}/suspend`, { reason: 'Customer complaints' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.captain.isOnline, false);
    assert.equal(res.body.data.captain.verificationStatus, 'suspended');
    assert.equal((await api('get', '/captains/me/availability', { token: cap.token() })).status, 401, 'sessions revoked');
    assert.equal((await post('/captain/login', { mobile: cap.mobile, password: 'x' })).status, 401);
  });

  await t.test('rides nobody accepts are cancelled by the system', async () => {
    const c = await makeCustomer();
    const r = (await requestRide(c)).body.data.ride;
    await sequelize.query("UPDATE rides SET requested_at = now() - interval '1 hour' WHERE id = :id", { replacements: { id: r.id } });
    assert.ok((await expireUnmatchedRides()) >= 1);
    const stored = await Ride.findByPk(r.id);
    assert.equal(stored.status, 'cancelled');
    assert.equal(stored.cancelledBy, 'system');
    const view = await api('get', `/rides/${r.id}`, { token: c.tokens.accessToken });
    assert.equal(view.body.data.ride.cancellation.by, 'system');
  });

  await t.test('responses never contain secrets', () => {
    assert.ok(h.assertNoSecrets() > 100);
    for (const res of h.responses) {
      const text = JSON.stringify(res.body);
      assert.ok(!/"(phone|email|passwordHash|currentLocation|lastSeenAt)":/.test(text) || res.req.path.startsWith('/api/v1/admin') || res.req.path.startsWith('/api/v1/auth') || res.req.path.startsWith('/api/v1/captains'), `${res.req.path} leaked account fields`);
    }
  });
});
