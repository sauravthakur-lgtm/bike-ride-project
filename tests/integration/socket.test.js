// Runs against pahadiride_test_db only (npm run test:integration sets NODE_ENV=test).
process.env.SOCKET_AUTH_RECHECK_SECONDS = '0'; // re-check on every event so state changes are seen at once
const h = require('./helpers'); // raises rate limits before the config loads

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const { io: connectClient } = require('socket.io-client');

const env = require('../../src/config/env');
const { sequelize, User, CaptainProfile } = require('../../src/database/models');
const { setOtpProvider } = require('../../src/modules/auth/otpProviders');
const { initSocket } = require('../../src/sockets/socket');
const { ISSUER } = require('../../src/utils/jwt');

const { mockProvider, newMobile, post, signIn, requestOtp } = h;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('Socket.IO authentication and session enforcement', async (t) => {
  h.assertTestDatabase();
  await h.truncateAll();
  setOtpProvider(mockProvider);

  const server = http.createServer(h.app);
  const io = initSocket(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const clients = [];

  t.after(async () => {
    for (const c of clients) c.close();
    await new Promise((resolve) => io.close(resolve));
    setOtpProvider(null);
    await h.truncateAll();
    await sequelize.close();
  });

  /** Resolves { socket } on connect or { error } on connect_error. */
  function connect(auth) {
    return new Promise((resolve) => {
      const socket = connectClient(url, { auth, transports: ['websocket'], reconnection: false, forceNew: true });
      clients.push(socket);
      socket.once('connect', () => resolve({ socket }));
      socket.once('connect_error', (error) => {
        socket.close();
        resolve({ error });
      });
    });
  }
  /** Resolves with the disconnect reason and any auth:* event received, or 'still-connected'. */
  function disconnection(socket, timeoutMs = 3000) {
    return new Promise((resolve) => {
      let notice = null;
      socket.on('auth:revoked', (m) => (notice = { event: 'auth:revoked', ...m }));
      socket.on('auth:expired', (m) => (notice = { event: 'auth:expired', ...m }));
      const timer = setTimeout(() => resolve({ reason: 'still-connected' }), timeoutMs);
      socket.once('disconnect', (reason) => {
        clearTimeout(timer);
        setTimeout(() => resolve({ reason, notice }), 20);
      });
    });
  }
  const serverSocketsIn = async (room) => (await io.in(room).fetchSockets()).map((s) => s.data.user);

  const customerMobile = newMobile();
  const customer = await signIn('customer', customerMobile, { fullName: 'Socket Customer' });
  const captainMobile = newMobile();
  await post('/captain/register', { fullName: 'Socket Captain', mobile: captainMobile, password: 'socket-pass-1' });
  const captain = await signIn('captain', captainMobile, { password: 'socket-pass-1' });

  await t.test('unauthenticated and invalid handshakes are refused', async () => {
    const { sub, sid } = jwt.decode(customer.tokens.accessToken);
    const sign = (claims, secret = env.JWT_ACCESS_SECRET, opts = {}) =>
      jwt.sign(claims, secret, { issuer: ISSUER, subject: sub, expiresIn: '5m', ...opts });
    const cases = {
      'no token': [{}, 'Authentication required'],
      'non-string token': [{ token: { forged: true } }, 'Authentication required'],
      garbage: [{ token: 'not-a-jwt' }, 'Invalid or expired token'],
      'wrong secret': [{ token: sign({ role: 'customer', sid }, env.JWT_REFRESH_SECRET) }, 'Invalid or expired token'],
      expired: [{ token: sign({ role: 'customer', sid }, env.JWT_ACCESS_SECRET, { expiresIn: -10 }) }, 'Invalid or expired token'],
      'forged role': [{ token: sign({ role: 'captain', sid }) }, 'Invalid or expired token'],
      'unknown session': [{ token: sign({ role: 'customer', sid: '00000000-0000-4000-8000-000000000000' }) }, 'Invalid or expired token'],
    };
    for (const [name, [auth, message]] of Object.entries(cases)) {
      const { error } = await connect(auth);
      assert.ok(error, `${name} should be refused`);
      assert.equal(error.message, message, name);
      assert.equal(error.data.status, 401, name);
    }
  });

  await t.test('customer and captain connect; identity comes only from the token', async () => {
    const c = await connect({ token: customer.tokens.accessToken, role: 'admin', userId: captain.user.id });
    const k = await connect({ token: captain.tokens.accessToken });
    assert.ok(c.socket?.connected && k.socket?.connected);
    assert.deepEqual(await serverSocketsIn(`user:${customer.user.id}`), [
      { id: customer.user.id, role: 'customer', sessionId: customer.tokens.sessionId },
    ]);
    assert.deepEqual(await serverSocketsIn(`user:${captain.user.id}`), [
      { id: captain.user.id, role: 'captain', sessionId: captain.tokens.sessionId },
    ]);
    c.socket.close();
    k.socket.close();
  });

  await t.test('private rooms: an event for one user never reaches another', async () => {
    const c = await connect({ token: customer.tokens.accessToken });
    const k = await connect({ token: captain.tokens.accessToken });
    const received = { customer: [], captain: [] };
    c.socket.on('test:private', (m) => received.customer.push(m));
    k.socket.on('test:private', (m) => received.captain.push(m));
    io.to(`user:${customer.user.id}`).emit('test:private', 'for-customer');
    io.to(`session:${captain.tokens.sessionId}`).emit('test:private', 'for-captain-session');
    await wait(150);
    assert.deepEqual(received, { customer: ['for-customer'], captain: ['for-captain-session'] });

    // Clients cannot join rooms: there is no join handler, and unknown events do nothing.
    c.socket.emit('join', `user:${captain.user.id}`);
    await wait(100);
    io.to(`user:${captain.user.id}`).emit('test:private', 'captain-only');
    await wait(150);
    assert.deepEqual(received.customer, ['for-customer']);
    c.socket.close();
    k.socket.close();
  });

  await t.test('logout disconnects the session socket immediately; other sessions stay', async () => {
    const s1 = await signIn('customer', customerMobile);
    const s2 = await signIn('customer', customerMobile);
    const a = await connect({ token: s1.tokens.accessToken });
    const b = await connect({ token: s2.tokens.accessToken });
    const aGone = disconnection(a.socket);
    const bGone = disconnection(b.socket, 600);
    assert.equal((await post('/logout', undefined, s1.tokens.accessToken)).status, 200);
    assert.equal((await aGone).reason, 'io server disconnect');
    assert.equal((await bGone).reason, 'still-connected');
    const again = await connect({ token: s1.tokens.accessToken });
    assert.equal(again.error?.message, 'Invalid or expired token', 'revoked session cannot reconnect');
    b.socket.close();
  });

  await t.test('password change disconnects other sessions but keeps the current one', async () => {
    const current = await signIn('customer', customerMobile);
    const other = await signIn('customer', customerMobile);
    const cur = await connect({ token: current.tokens.accessToken });
    const oth = await connect({ token: other.tokens.accessToken });
    const othGone = disconnection(oth.socket);
    const curGone = disconnection(cur.socket, 600);
    const res = await post('/set-password', { newPassword: 'socket-pass-2' }, current.tokens.accessToken);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await othGone).reason, 'io server disconnect');
    assert.equal((await curGone).reason, 'still-connected');

    // A password reset ends every session, including this one.
    const code = await requestOtp('customer', customerMobile, '/forgot-password/request-otp');
    const curGoneNow = disconnection(cur.socket);
    assert.equal((await post('/forgot-password/reset', { mobile: customerMobile, otp: code, newPassword: 'socket-pass-3' })).status, 200);
    assert.equal((await curGoneNow).reason, 'io server disconnect');
  });

  await t.test('refresh-token replay revokes the session and its socket', async (st) => {
    st.mock.method(console, 'warn', () => {});
    const s = await signIn('customer', customerMobile);
    const rotated = (await post('/refresh', { refreshToken: s.tokens.refreshToken })).body.data.tokens;
    const live = await connect({ token: rotated.accessToken });
    const gone = disconnection(live.socket);
    assert.equal((await post('/refresh', { refreshToken: s.tokens.refreshToken })).status, 401);
    assert.equal((await gone).reason, 'io server disconnect');
  });

  await t.test('access-token expiry closes the socket with auth:expired', async () => {
    const s = await signIn('customer', customerMobile);
    const shortLived = jwt.sign({ role: 'customer', sid: s.tokens.sessionId }, env.JWT_ACCESS_SECRET, {
      issuer: ISSUER,
      subject: s.user.id,
      expiresIn: 2,
    });
    const live = await connect({ token: shortLived });
    assert.ok(live.socket?.connected);
    const result = await disconnection(live.socket, 4000);
    assert.equal(result.reason, 'io server disconnect');
    assert.equal(result.notice?.event, 'auth:expired');
  });

  await t.test('suspended captains are refused, and dropped on their next event', async () => {
    const setStatus = async (verificationStatus) => {
      const profile = await CaptainProfile.findOne({ where: { userId: captain.user.id } });
      await profile.update({ verificationStatus });
    };
    const live = await connect({ token: captain.tokens.accessToken });
    assert.ok(live.socket?.connected);
    await setStatus('suspended');
    const gone = disconnection(live.socket);
    live.socket.emit('any:event', {});
    const result = await gone;
    assert.equal(result.reason, 'io server disconnect');
    assert.deepEqual(result.notice, { event: 'auth:revoked', message: 'Captain account is suspended' });

    const refused = await connect({ token: captain.tokens.accessToken });
    assert.equal(refused.error?.message, 'Captain account is suspended');
    assert.equal(refused.error?.data.status, 403);
    await setStatus('pending');
    assert.ok((await connect({ token: captain.tokens.accessToken })).socket?.connected, 'pending captains may connect');
  });

  await t.test('disabled accounts are dropped on their next event and refused afterwards', async () => {
    const s = await signIn('customer', customerMobile);
    const live = await connect({ token: s.tokens.accessToken });
    await User.update({ isActive: false }, { where: { id: s.user.id } });
    const gone = disconnection(live.socket);
    live.socket.emit('any:event', {});
    assert.equal((await gone).reason, 'io server disconnect');
    assert.equal((await connect({ token: s.tokens.accessToken })).error?.message, 'Invalid or expired token');
    await User.update({ isActive: true }, { where: { id: s.user.id } });
  });
});
