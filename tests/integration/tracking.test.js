// Runs against pahadiride_test_db only (npm run test:integration sets NODE_ENV=test).
// Location limits are the production defaults (2 s interval, 30 s max age, 70 m/s); only the
// suite's switches are set here: booking and admin tracking on, and auth re-checked on every event.
process.env.RIDE_BOOKING_ENABLED = 'true';
process.env.RIDE_RATE_LIMIT_MAX_REQUESTS = '100000';
process.env.ADMIN_LIVE_TRACKING_ENABLED = 'true';
process.env.SOCKET_AUTH_RECHECK_SECONDS = '0';
const h = require('./helpers');

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const { io: connectClient } = require('socket.io-client');

const env = require('../../src/config/env');
const { sequelize, User } = require('../../src/database/models');
const { setOtpProvider } = require('../../src/modules/auth/otpProviders');
const { initSocket } = require('../../src/sockets/socket');
const { ISSUER } = require('../../src/utils/jwt');
const { SHIMLA_ZONE, createRideWorld } = require('./fixtures');

const { api } = h;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const P0 = { latitude: 31.104, longitude: 77.173 }; // near the Mall Road pickup

test('live GPS tracking', async (t) => {
  h.assertTestDatabase();
  assert.equal(env.LOCATION_MIN_INTERVAL_MS, 2000, 'production default interval');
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

  // ---------- helpers ----------
  /** Connects and records every tracking event the socket receives. */
  function connect(token) {
    return new Promise((resolve) => {
      const s = connectClient(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
      sockets.push(s);
      s.got = { updated: [], stopped: [] };
      s.on('ride:location:updated', (p) => s.got.updated.push(p));
      s.on('ride:tracking:stopped', (p) => s.got.stopped.push(p));
      s.once('connect', () => resolve(s));
      s.once('connect_error', (error) => {
        s.close();
        resolve({ error });
      });
    });
  }
  const send = (s, event, payload) => s.timeout(3000).emitWithAck(event, payload);
  const disconnected = (s, ms = 3000) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve('still-connected'), ms);
      s.once('disconnect', (reason) => {
        clearTimeout(timer);
        resolve(reason);
      });
    });
  const fix = (rideId, point, offsetMs = 0, extra = {}) => ({ rideId, ...point, recordedAt: new Date(Date.now() + offsetMs).toISOString(), ...extra });
  const nudge = (point, dLat) => ({ latitude: point.latitude + dLat, longitude: point.longitude });

  // Respect the per-captain interval between fixes that are meant to be accepted.
  const lastAccepted = new Map();
  async function publish(captain, s, rideId, point, extra) {
    const wait = (lastAccepted.get(captain.userId) ?? 0) + env.LOCATION_MIN_INTERVAL_MS + 100 - Date.now();
    if (wait > 0) await sleep(wait);
    const payload = fix(rideId, point, 0, extra);
    const ack = await send(s, 'captain:location:update', payload);
    if (ack.ok) lastAccepted.set(captain.userId, Date.now());
    return { ack, payload };
  }
  async function storedLocation(captainId) {
    const [[row]] = await sequelize.query(
      `SELECT ST_Y(current_location::geometry) AS latitude, ST_X(current_location::geometry) AS longitude, location_updated_at
         FROM captain_profiles WHERE id = :captainId`,
      { replacements: { captainId } },
    );
    return row;
  }
  async function waitForStored(captainId, recordedAt) {
    for (let i = 0; i < 40; i += 1) {
      const row = await storedLocation(captainId);
      if (row.location_updated_at?.toISOString() === recordedAt) return row;
      await sleep(25);
    }
    return storedLocation(captainId);
  }

  // ---------- fixtures ----------
  const world = await createRideWorld();
  const zone = await world.asAdmin('post', '/service-zones', { name: 'Shimla core', boundary: SHIMLA_ZONE, isActive: true });
  assert.equal(zone.status, 201);
  const captainA = await world.makeCaptain();
  const captainB = await world.makeCaptain();
  const customer1 = await world.makeCustomer();
  const customer2 = await world.makeCustomer();
  const bystander = await world.makeCustomer();
  const ride1 = (await world.requestRide(customer1)).body.data.ride;
  const ride2 = (await world.requestRide(customer2)).body.data.ride;
  assert.equal((await api('post', `/rides/${ride1.id}/accept`, { token: captainA.token(), body: {} })).status, 200);
  assert.equal((await api('post', `/rides/${ride2.id}/accept`, { token: captainB.token(), body: {} })).status, 200);

  const sock = {
    c1: await connect(customer1.tokens.accessToken),
    c2: await connect(customer2.tokens.accessToken),
    bystander: await connect(bystander.tokens.accessToken),
    capA: await connect(captainA.token()),
    capB: await connect(captainB.token()),
    admin: await connect(world.admin.tokens.accessToken),
  };
  await sleep(100); // auto-joins from the earlier acceptance happened before these sockets existed

  // ---------- authentication ----------
  await t.test('tracking needs an authenticated, live session', async () => {
    assert.equal((await connect(undefined)).error?.message, 'Authentication required');
    const expired = jwt.sign({ role: 'customer', sid: customer1.tokens.sessionId }, env.JWT_ACCESS_SECRET, {
      issuer: ISSUER,
      subject: customer1.user.id,
      expiresIn: -10,
    });
    assert.equal((await connect(expired)).error?.message, 'Invalid or expired token');

    // Revoked session: the socket is dropped and cannot come back.
    const extra = await h.signIn('customer', customer1.user.mobile);
    const s = await connect(extra.tokens.accessToken);
    const gone = disconnected(s);
    assert.equal((await api('post', '/auth/logout', { token: extra.tokens.accessToken })).status, 200);
    assert.equal(await gone, 'io server disconnect');
    assert.equal((await connect(extra.tokens.accessToken)).error?.message, 'Invalid or expired token');

    // Disabled account: dropped on its next tracking event.
    const temp = await world.makeCustomer();
    const ts = await connect(temp.tokens.accessToken);
    await User.update({ isActive: false }, { where: { id: temp.user.id } });
    const tsGone = disconnected(ts);
    ts.emit('ride:location:subscribe', { rideId: ride1.id });
    assert.equal(await tsGone, 'io server disconnect');

    // Suspended captain: signed out everywhere, socket closed, cannot reconnect.
    const capD = await world.makeCaptain();
    const ds = await connect(capD.token());
    const dsGone = disconnected(ds);
    assert.equal((await world.asAdmin('post', `/captains/${capD.captainId}/suspend`, { reason: 'Test suspension' })).status, 200);
    assert.equal(await dsGone, 'io server disconnect');
    assert.ok((await connect(capD.token())).error);
  });

  // ---------- authorization ----------
  await t.test('subscriptions: own ride only; admins need a reason', async (st) => {
    let ack = await send(sock.c1, 'ride:location:subscribe', { rideId: ride1.id });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    assert.equal(ack.status, 'accepted');
    assert.deepEqual((await send(sock.c1, 'ride:location:subscribe', { rideId: ride1.id })).ok, true, 'repeat is harmless');
    assert.equal((await send(sock.c2, 'ride:location:subscribe', { rideId: ride1.id })).code, 'RIDE_NOT_FOUND', "another customer's ride");
    assert.equal((await send(sock.c1, 'ride:location:subscribe', { rideId: '00000000-0000-4000-8000-000000000000' })).code, 'RIDE_NOT_FOUND');
    assert.equal((await send(sock.c1, 'ride:location:subscribe', { rideId: 'nope' })).code, 'INVALID_PAYLOAD');
    assert.equal((await send(sock.c1, 'ride:location:subscribe', 'not-an-object')).code, 'INVALID_PAYLOAD');
    assert.equal((await send(sock.capA, 'ride:location:subscribe', { rideId: ride1.id })).code, 'NOT_ALLOWED');
    assert.equal((await send(sock.c2, 'ride:location:subscribe', { rideId: ride2.id })).ok, true);

    assert.match((await send(sock.admin, 'ride:location:subscribe', { rideId: ride1.id })).message, /reason is required/);
    const logs = [];
    st.mock.method(console, 'log', (line) => logs.push(line));
    ack = await send(sock.admin, 'ride:location:subscribe', { rideId: ride1.id, reason: 'SOS follow-up\ninjected' });
    assert.equal(ack.ok, true);
    assert.equal(logs.length, 1);
    assert.match(logs[0], new RegExp(`admin=${world.admin.user.id} ride=${ride1.id} reason="SOS follow-up injected"`));

    // Without a callback, errors arrive as ride:tracking:error.
    const err = new Promise((resolve) => sock.c2.once('ride:tracking:error', resolve));
    sock.c2.emit('ride:location:subscribe', { rideId: ride1.id });
    assert.equal((await err).code, 'RIDE_NOT_FOUND');
  });

  await t.test('only the assigned captain can publish for a ride', async () => {
    assert.equal((await send(sock.capB, 'captain:location:update', fix(ride1.id, P0))).code, 'RIDE_NOT_FOUND', "captain B on A's ride");
    assert.equal((await send(sock.capA, 'captain:location:update', fix(ride2.id, P0))).code, 'RIDE_NOT_FOUND', "captain A on B's ride");
    assert.equal((await send(sock.c1, 'captain:location:update', fix(ride1.id, P0))).code, 'NOT_ALLOWED', 'customers cannot publish');
    assert.equal((await send(sock.admin, 'captain:location:update', fix(ride1.id, P0))).code, 'NOT_ALLOWED');
    const idle = await world.makeCaptain();
    const idleSocket = await connect(idle.token());
    assert.equal((await send(idleSocket, 'captain:location:update', fix(ride1.id, P0))).code, 'RIDE_NOT_FOUND', 'unassigned captain');
    idleSocket.close();
  });

  // ---------- GPS ----------
  let lastFix;
  await t.test('GPS validation, guard rules and persistence', async () => {
    const first = await publish(captainA, sock.capA, ride1.id, P0, { accuracy: 6, heading: 90, speed: 4.5 });
    assert.deepEqual(first.ack, { ok: true, rideId: ride1.id, recordedAt: first.payload.recordedAt });
    let row = await waitForStored(captainA.captainId, first.payload.recordedAt);
    assert.deepEqual([row.latitude, row.longitude], [P0.latitude, P0.longitude], 'first fix is saved');

    const code = async (payload) => (await send(sock.capA, 'captain:location:update', payload)).code;
    assert.equal(await code(fix(ride1.id, nudge(P0, 0.0001))), 'RATE_LIMITED', 'faster than the interval');
    await sleep(env.LOCATION_MIN_INTERVAL_MS + 100);
    assert.equal(await code(fix(ride1.id, { latitude: 90.5, longitude: 77.17 })), 'INVALID_PAYLOAD');
    assert.equal(await code(fix(ride1.id, { latitude: 31.1, longitude: 181 })), 'INVALID_PAYLOAD');
    assert.equal(await code(fix(ride1.id, P0, 0, { speed: 99 })), 'INVALID_PAYLOAD');
    assert.equal(await code(fix(ride1.id, P0, 0, { captainId: captainB.captainId })), 'INVALID_PAYLOAD', 'no client-chosen identity');
    assert.equal(await code(fix(ride1.id, P0, -60000)), 'STALE');
    assert.equal(await code(fix(ride1.id, P0, 60000)), 'FUTURE_TIMESTAMP');
    assert.equal(await code({ ...fix(ride1.id, P0), recordedAt: new Date(Date.parse(first.payload.recordedAt) - 1000).toISOString() }), 'OUT_OF_ORDER');
    assert.equal(await code(fix(ride1.id, { latitude: 32.2432, longitude: 77.1892 })), 'IMPLAUSIBLE_JUMP', 'Shimla to Manali in seconds');

    // Small move: relayed, not written (throttled).
    const second = await publish(captainA, sock.capA, ride1.id, nudge(P0, 0.0001));
    assert.equal(second.ack.ok, true);
    await sleep(150);
    row = await storedLocation(captainA.captainId);
    assert.equal(row.location_updated_at.toISOString(), first.payload.recordedAt, 'small move not written');

    // 100 m from the stored point: written.
    const third = await publish(captainA, sock.capA, ride1.id, nudge(P0, 0.0009));
    assert.equal(third.ack.ok, true);
    row = await waitForStored(captainA.captainId, third.payload.recordedAt);
    assert.deepEqual([row.latitude, row.longitude], [P0.latitude + 0.0009, P0.longitude]);
    lastFix = third.payload;

    await sleep(150);
    assert.equal(sock.c1.got.updated.length, 3, 'subscribed customer got each accepted fix once (no duplicates)');
    assert.deepEqual(sock.c1.got.updated[2], { ...third.payload, accuracy: null, heading: null, speed: null });
    assert.deepEqual(sock.c1.got.updated[0], { ...first.payload, accuracy: 6, heading: 90, speed: 4.5 });
    assert.equal(sock.admin.got.updated.length, 3, 'authorised admin receives the stream');
  });

  // ---------- reconnection ----------
  await t.test('customer and captain reconnect; queued stale fixes are refused', async () => {
    sock.c1.close();
    sock.c1 = await connect(customer1.tokens.accessToken);
    const ack = await send(sock.c1, 'ride:location:subscribe', { rideId: ride1.id });
    assert.equal(ack.ok, true);
    assert.deepEqual(ack.lastLocation, { ...lastFix, accuracy: null, heading: null, speed: null }, 'recent position offered with its timestamp');

    sock.capA.close();
    sock.capA = await connect(captainA.token());
    const queuedOld = { ...fix(ride1.id, P0), recordedAt: new Date(Date.parse(lastFix.recordedAt) - 500).toISOString() };
    await sleep(env.LOCATION_MIN_INTERVAL_MS + 100);
    assert.equal((await send(sock.capA, 'captain:location:update', queuedOld)).code, 'OUT_OF_ORDER', 'replayed older fix');
    assert.equal((await send(sock.capA, 'captain:location:update', fix(ride1.id, P0, -45000))).code, 'STALE', 'fix queued too long');
    const fresh = await publish(captainA, sock.capA, ride1.id, nudge(P0, 0.001));
    assert.equal(fresh.ack.ok, true);
    await sleep(150);
    assert.deepEqual(sock.c1.got.updated.map((u) => u.recordedAt), [fresh.payload.recordedAt], 'new socket receives new fixes only');
  });

  // ---------- privacy ----------
  await t.test('locations never leave the ride room', async () => {
    const b = await publish(captainB, sock.capB, ride2.id, nudge(P0, 0.0002));
    assert.equal(b.ack.ok, true);
    await sleep(150);
    assert.deepEqual(sock.c2.got.updated.map((u) => u.rideId), [ride2.id], 'customer 2 sees only ride 2');
    assert.ok(sock.c1.got.updated.every((u) => u.rideId === ride1.id), 'customer 1 never sees ride 2');
    assert.deepEqual(sock.bystander.got.updated, [], 'unrelated customer receives nothing');
    assert.deepEqual(sock.capA.got.updated, [], 'captains receive no location streams');
    assert.deepEqual(sock.capB.got.updated, []);
    assert.ok(sock.admin.got.updated.every((u) => u.rideId === ride1.id), 'admin only gets rides they subscribed to');
    for (const u of [...sock.c1.got.updated, ...sock.c2.got.updated]) {
      assert.deepEqual(Object.keys(u).sort(), ['accuracy', 'heading', 'latitude', 'longitude', 'recordedAt', 'rideId', 'speed']);
    }
  });

  // ---------- lifecycle ----------
  await t.test('tracking continues through arriving and in_progress', async () => {
    for (const action of ['arrive', 'start']) {
      assert.equal((await api('post', `/rides/${ride1.id}/${action}`, { token: captainA.token() })).status, 200);
      const r = await publish(captainA, sock.capA, ride1.id, nudge(P0, 0.001 + (action === 'start' ? 0.0004 : 0.0002)));
      assert.equal(r.ack.ok, true, `${action}: ${JSON.stringify(r.ack)}`);
    }
  });

  await t.test('completion stops tracking for that ride only', async () => {
    const stopped = new Promise((resolve) => sock.c1.once('ride:tracking:stopped', resolve));
    assert.equal((await api('post', `/rides/${ride1.id}/complete`, { token: captainA.token() })).status, 200);
    assert.deepEqual(await stopped, { rideId: ride1.id, status: 'completed' });
    await sleep(env.LOCATION_MIN_INTERVAL_MS + 100);
    const after = await send(sock.capA, 'captain:location:update', fix(ride1.id, P0));
    assert.equal(after.code, 'TRACKING_NOT_ACTIVE');
    assert.equal((await send(sock.c1, 'ride:location:subscribe', { rideId: ride1.id })).code, 'TRACKING_NOT_ACTIVE');
    const [room] = await io.in(`ride:${ride1.id}:tracking`).fetchSockets();
    assert.equal(room, undefined, 'room emptied');

    // Ride 2 is unaffected.
    const before = sock.c2.got.updated.length;
    const b = await publish(captainB, sock.capB, ride2.id, nudge(P0, 0.0006));
    assert.equal(b.ack.ok, true);
    await sleep(150);
    assert.equal(sock.c2.got.updated.length, before + 1);
  });

  await t.test('cancellation stops tracking and refuses later fixes', async () => {
    const stopped = new Promise((resolve) => sock.c2.once('ride:tracking:stopped', resolve));
    assert.equal((await api('post', `/rides/${ride2.id}/cancel`, { token: customer2.tokens.accessToken, body: { reason: 'Plans changed' } })).status, 200);
    assert.deepEqual(await stopped, { rideId: ride2.id, status: 'cancelled' });
    await sleep(env.LOCATION_MIN_INTERVAL_MS + 100);
    assert.equal((await send(sock.capB, 'captain:location:update', fix(ride2.id, P0))).code, 'TRACKING_NOT_ACTIVE');
  });

  await t.test('no tracking while searching; customers are joined automatically on acceptance', async () => {
    const customer3 = await world.makeCustomer();
    const c3 = await connect(customer3.tokens.accessToken);
    const ride3 = (await world.requestRide(customer3)).body.data.ride;
    const ack = await send(c3, 'ride:location:subscribe', { rideId: ride3.id });
    assert.equal(ack.code, 'TRACKING_NOT_ACTIVE');
    assert.equal(ack.status, 'searching');
    assert.equal((await api('post', `/rides/${ride3.id}/accept`, { token: captainA.token(), body: {} })).status, 200);
    await sleep(100);
    const r = await publish(captainA, sock.capA, ride3.id, nudge(P0, 0.0005));
    assert.equal(r.ack.ok, true, JSON.stringify(r.ack));
    await sleep(150);
    assert.deepEqual(c3.got.updated.map((u) => u.rideId), [ride3.id], 'received without subscribing');
    assert.deepEqual(sock.bystander.got.updated, [], 'still nothing for unrelated users');
  });
});
