// Runs against pahadiride_test_db only (npm run test:integration sets NODE_ENV=test).
const h = require('./helpers'); // first: raises rate limits before the config loads

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { Op } = require('sequelize');

const env = require('../../src/config/env');
const { sequelize, User, CaptainProfile, OtpCode, RefreshToken } = require('../../src/database/models');
const { setOtpProvider } = require('../../src/modules/auth/otpProviders');
const disabledProvider = require('../../src/modules/auth/otpProviders/disabled.provider');
const { authenticate, authorizeRoles, requireApprovedCaptain } = require('../../src/middleware/auth.middleware');
const { errorHandler } = require('../../src/middleware/error.middleware');
const { ISSUER } = require('../../src/utils/jwt');

const { sentOtps, mockProvider, newMobile, call, post, get, clearOtpLimits, requestOtp, signIn, otherCode } = h;

test('authentication API', async (t) => {
  h.assertTestDatabase();
  const truncate = h.truncateAll;
  await truncate();
  setOtpProvider(mockProvider);
  t.after(async () => {
    setOtpProvider(null);
    await truncate();
    await sequelize.close();
  });

  const customerMobile = newMobile();
  const captainMobile = newMobile();
  const captainPassword = 'captain-pass-1';
  let customer;
  let captain;

  await t.test('1. customer OTP request stores only a hash and enforces cooldown', async () => {
    const res = await post('/customer/request-otp', { mobile: customerMobile.slice(3) });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.devOtp, undefined);
    const code = sentOtps.get(customerMobile);
    assert.match(code, /^\d{6}$/);

    const rows = await OtpCode.findAll({ where: { mobile: customerMobile } });
    assert.equal(rows.length, 1);
    assert.match(rows[0].otpHash, /^[0-9a-f]{64}$/);
    assert.ok(!rows[0].otpHash.includes(code));

    const again = await post('/customer/request-otp', { mobile: customerMobile });
    assert.equal(again.status, 429);
    assert.ok(Number(again.headers['retry-after']) > 0);
    assert.equal((await post('/customer/request-otp', { mobile: '12345' })).status, 422);
  });

  await t.test('OTP delivery that is unavailable is reported, never faked', async () => {
    setOtpProvider(disabledProvider);
    const mobile = newMobile();
    const res = await post('/customer/request-otp', { mobile });
    setOtpProvider(mockProvider);
    assert.equal(res.status, 503);
    assert.equal(await OtpCode.count({ where: { mobile } }), 0);
  });

  await t.test('2. customer OTP verification creates exactly one account', async () => {
    const code = sentOtps.get(customerMobile);
    const noName = await post('/customer/verify-otp', { mobile: customerMobile, otp: code });
    assert.equal(noName.status, 422);

    const res = await post('/customer/verify-otp', { mobile: customerMobile, otp: code, fullName: 'Asha Thakur', role: 'admin' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    customer = res.body.data;
    assert.equal(customer.isNewUser, true);
    assert.equal(customer.user.role, 'customer');
    assert.equal(customer.user.mobileVerified, true);

    const [session] = await RefreshToken.findAll({ where: { userId: customer.user.id } });
    assert.equal(session.familyId, customer.tokens.sessionId);
    assert.notEqual(session.tokenHash, customer.tokens.refreshToken);
    assert.ok((await OtpCode.findOne({ where: { mobile: customerMobile } })).consumedAt);

    const reused = await post('/customer/verify-otp', { mobile: customerMobile, otp: code, fullName: 'Asha Thakur' });
    assert.equal(reused.status, 401, 'an OTP works only once');

    const again = await signIn('customer', customerMobile);
    assert.equal(again.isNewUser, false);
    assert.equal(again.user.id, customer.user.id);
    assert.equal(await User.count({ where: { phone: customerMobile } }), 1);

    const me = await get('/customer/me', customer.tokens.accessToken);
    assert.equal(me.status, 200);
    assert.equal(me.body.data.user.id, customer.user.id);
  });

  await t.test('3. duplicate customer registration is rejected; roles cannot be self-assigned', async () => {
    const mobile = newMobile();
    const body = { fullName: 'Ravi Kumar', mobile, email: 'Ravi@Example.com', role: 'admin' };
    const res = await post('/customer/register', body);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.user.role, 'customer');
    assert.equal(res.body.data.user.email, 'ravi@example.com');
    assert.equal(res.body.data.user.mobileVerified, false);
    assert.equal(res.body.data.tokens, undefined);

    const dup = await post('/customer/register', body);
    assert.equal(dup.status, 409);
    assert.equal((await post('/customer/register', { fullName: 'X Y', mobile: customerMobile })).status, 409);
    assert.equal(await User.count({ where: { phone: mobile } }), 1);
  });

  await t.test('4. captain registration creates user and pending profile atomically', async () => {
    const res = await post('/captain/register', {
      fullName: 'Vikram Negi',
      mobile: captainMobile,
      password: captainPassword,
      licenceNumber: 'hp01 20200001234',
      licenceExpiry: '2031-05-01',
      verificationStatus: 'verified',
      role: 'admin',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.user.role, 'captain');
    assert.equal(res.body.data.captainProfile.verificationStatus, 'pending');
    assert.equal(res.body.data.captainProfile.licenceNumber, 'HP0120200001234');
    assert.equal(res.body.data.approval.isApproved, false);

    // Duplicate licence fails the profile insert, so the user insert is rolled back too.
    const other = newMobile();
    const dup = await post('/captain/register', { fullName: 'Other Captain', mobile: other, licenceNumber: 'HP0120200001234', licenceExpiry: '2031-05-01' });
    assert.equal(dup.status, 409);
    assert.equal(await User.count({ where: { phone: other } }), 0);

    assert.equal((await post('/captain/register', { fullName: 'No Licence', mobile: newMobile() })).status, 201);
    assert.equal((await post('/captain/register', { fullName: 'Half Licence', mobile: newMobile(), licenceNumber: 'HP0199999' })).status, 422);
    assert.equal((await post('/captain/login', { mobile: captainMobile, password: captainPassword })).status, 403, 'unverified mobile');
  });

  await t.test('5. captain OTP verification signs in a pending captain', async () => {
    const unknown = newMobile();
    assert.equal((await post('/captain/request-otp', { mobile: unknown })).status, 200);
    assert.equal(sentOtps.has(unknown), false, 'no OTP for numbers without a captain account');
    await requestOtp('captain', customerMobile);
    assert.equal(sentOtps.has(customerMobile), false, 'no captain OTP for a customer number');

    captain = await signIn('captain', captainMobile, { password: captainPassword });
    assert.equal(captain.user.role, 'captain');
    assert.deepEqual(captain.approval, { status: 'pending', isApproved: false, rejectionReason: null });

    const me = await get('/captain/me', captain.tokens.accessToken);
    assert.equal(me.status, 200);
    assert.equal(me.body.data.user.mobileVerified, true);
    assert.equal(me.body.data.captainProfile.verificationStatus, 'pending');
  });

  await t.test('6. only approved captains pass requireApprovedCaptain; suspended captains cannot sign in', async () => {
    const probe = express();
    probe.get('/approved-only', authenticate, authorizeRoles('captain'), requireApprovedCaptain, (req, res) => res.json({ ok: true }));
    probe.use(errorHandler);
    const hit = (token) => request(probe).get('/approved-only').set('Authorization', `Bearer ${token}`);
    // Instance update: model-level validators need the whole record (licence present).
    const setStatus = async (verificationStatus) => {
      const profile = await CaptainProfile.findOne({ where: { userId: captain.user.id } });
      await profile.update({ verificationStatus, verifiedAt: verificationStatus === 'verified' ? new Date() : null });
    };

    assert.equal((await hit(captain.tokens.accessToken)).status, 403);
    await setStatus('rejected');
    assert.equal((await hit(captain.tokens.accessToken)).status, 403);
    await setStatus('verified');
    assert.equal((await hit(captain.tokens.accessToken)).status, 200);
    assert.equal((await hit(customer.tokens.accessToken)).status, 403);

    await setStatus('suspended');
    assert.equal((await post('/captain/login', { mobile: captainMobile, password: captainPassword })).status, 403);
    await requestOtp('captain', captainMobile);
    assert.equal(sentOtps.has(captainMobile), false, 'suspended captains get no OTP');
    await setStatus('pending');
  });

  await t.test('7. customer password login', async () => {
    const mobile = newMobile();
    const password = 'customer-pass-1';
    await post('/customer/register', { fullName: 'Meena Sharma', mobile, password });
    assert.equal((await post('/customer/login', { mobile, password })).status, 403, 'unverified mobile');

    await signIn('customer', mobile, { password });
    const ok = await post('/customer/login', { mobile, password });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.user.mobile, mobile);
    assert.ok(ok.body.data.tokens.accessToken);

    const wrong = await post('/customer/login', { mobile, password: 'wrong-password' });
    const unknown = await post('/customer/login', { mobile: newMobile(), password });
    const otpOnly = await post('/customer/login', { mobile: customerMobile, password });
    for (const res of [wrong, unknown, otpOnly]) {
      assert.equal(res.status, 401);
      assert.equal(res.body.message, 'Invalid mobile number or password');
    }
  });

  await t.test('first verification discards a password the verifier did not set', async () => {
    const mobile = newMobile();
    await post('/customer/register', { fullName: 'Number Squatter', mobile, password: 'squatter-pass-1' });
    await signIn('customer', mobile);
    assert.equal((await post('/customer/login', { mobile, password: 'squatter-pass-1' })).status, 401);
  });

  await t.test('8. captain password login', async () => {
    const ok = await post('/captain/login', { mobile: captainMobile, password: captainPassword });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.captainProfile.verificationStatus, 'pending');
    assert.ok(ok.body.data.tokens.refreshToken);
    const asCustomer = await post('/customer/login', { mobile: captainMobile, password: captainPassword });
    assert.equal(asCustomer.status, 401, 'captain credentials do not work on the customer app');
  });

  await t.test('9-11. wrong, expired and brute-forced OTPs are rejected', async () => {
    let code = await requestOtp('customer', customerMobile);
    const wrong = await post('/customer/verify-otp', { mobile: customerMobile, otp: otherCode(code) });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.message, 'Invalid or expired OTP');

    await OtpCode.update(
      { expiresAt: new Date(Date.now() - 1000) },
      { where: { mobile: customerMobile, consumedAt: null, invalidatedAt: null } },
    );
    assert.equal((await post('/customer/verify-otp', { mobile: customerMobile, otp: code })).status, 401, 'expired');

    code = await requestOtp('customer', customerMobile);
    for (let i = 0; i < env.OTP_MAX_ATTEMPTS; i += 1) {
      assert.equal((await post('/customer/verify-otp', { mobile: customerMobile, otp: otherCode(code) })).status, 401);
    }
    assert.equal((await post('/customer/verify-otp', { mobile: customerMobile, otp: code })).status, 401, 'locked after max attempts');
    const latest = await OtpCode.findOne({ where: { mobile: customerMobile }, order: [['createdAt', 'DESC']] });
    assert.equal(latest.attempts, env.OTP_MAX_ATTEMPTS);
    assert.ok(latest.invalidatedAt);
  });

  await t.test('OTP hourly cap per number', async () => {
    const mobile = newMobile();
    await sequelize.query(
      `INSERT INTO otp_codes (mobile, purpose, otp_hash, expires_at, invalidated_at, created_at)
       SELECT :mobile, 'customer_auth', repeat('a', 64), now(), now(), now() - (n || ' minutes')::interval
         FROM generate_series(5, 5 + :count - 1) AS n`,
      { replacements: { mobile, count: env.OTP_MAX_REQUESTS_PER_HOUR } },
    );
    const res = await post('/customer/request-otp', { mobile });
    assert.equal(res.status, 429);
    assert.equal(res.body.message, 'Too many OTP requests for this number');
  });

  await t.test('12-13. refresh rotates tokens; replaying an old token revokes the session', async (st) => {
    st.mock.method(console, 'warn', () => {});
    const session = await signIn('customer', customerMobile);
    const first = await post('/refresh', { refreshToken: session.tokens.refreshToken });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const rotated = first.body.data.tokens;
    assert.notEqual(rotated.refreshToken, session.tokens.refreshToken);
    assert.equal(rotated.sessionId, session.tokens.sessionId);

    const old = await RefreshToken.findOne({ where: { familyId: session.tokens.sessionId, replacedById: { [Op.ne]: null } } });
    assert.equal(old.revokedReason, 'rotated');
    assert.equal((await get('/customer/me', rotated.accessToken)).status, 200);

    assert.equal((await post('/refresh', { refreshToken: session.tokens.refreshToken })).status, 401, 'replay rejected');
    const family = await RefreshToken.findAll({ where: { familyId: session.tokens.sessionId } });
    assert.ok(family.every((row) => row.revokedAt));
    assert.ok(family.some((row) => row.revokedReason === 'reuse_detected'));
    assert.equal((await post('/refresh', { refreshToken: rotated.refreshToken })).status, 401, 'whole session revoked');
    assert.equal((await get('/customer/me', rotated.accessToken)).status, 401, 'access token of revoked session rejected');

    assert.equal((await post('/refresh', { refreshToken: 'x'.repeat(43) })).status, 401);
    assert.equal((await post('/refresh', { refreshToken: 'short' })).status, 422);
  });

  await t.test('14. logout revokes only the current session', async () => {
    const a = await signIn('customer', customerMobile);
    const b = await signIn('customer', customerMobile);
    assert.equal((await post('/logout', undefined, a.tokens.accessToken)).status, 200);
    assert.equal((await post('/refresh', { refreshToken: a.tokens.refreshToken })).status, 401);
    assert.equal((await get('/customer/me', a.tokens.accessToken)).status, 401);
    assert.equal((await get('/customer/me', b.tokens.accessToken)).status, 200);
  });

  await t.test('15. sessions list, single-session revoke and logout-all', async () => {
    const a = await signIn('customer', customerMobile);
    const b = await signIn('customer', customerMobile);
    const list = await get('/sessions', a.tokens.accessToken);
    assert.equal(list.status, 200);
    const { sessions } = list.body.data;
    assert.ok(sessions.some((s) => s.id === b.tokens.sessionId));
    assert.equal(sessions.find((s) => s.id === a.tokens.sessionId).current, true);
    for (const s of sessions) {
      assert.deepEqual(Object.keys(s).sort(), ['current', 'expiresAt', 'id', 'ipAddress', 'lastUsedAt', 'startedAt', 'userAgent']);
    }

    assert.equal((await call('delete', `/sessions/${b.tokens.sessionId}`, { token: a.tokens.accessToken })).status, 200);
    assert.equal((await get('/customer/me', b.tokens.accessToken)).status, 401);
    assert.equal((await call('delete', `/sessions/${b.tokens.sessionId}`, { token: a.tokens.accessToken })).status, 404);
    assert.equal((await call('delete', `/sessions/${captain.tokens.sessionId}`, { token: a.tokens.accessToken })).status, 404, "cannot revoke another user's session");

    const c = await signIn('customer', customerMobile);
    const all = await post('/logout-all', undefined, a.tokens.accessToken);
    assert.equal(all.status, 200);
    assert.ok(all.body.data.revokedSessions >= 2);
    for (const s of [a, c]) assert.equal((await post('/refresh', { refreshToken: s.tokens.refreshToken })).status, 401);
    assert.equal(await RefreshToken.count({ where: { userId: customer.user.id, revokedAt: null } }), 0);
  });

  await t.test('16-17. customers and captains cannot use each other\'s endpoints', async () => {
    const c = await signIn('customer', customerMobile);
    const k = await signIn('captain', captainMobile, { password: captainPassword });
    assert.equal((await get('/captain/me', c.tokens.accessToken)).status, 403);
    assert.equal((await get('/customer/me', k.tokens.accessToken)).status, 403);
    assert.equal((await get('/captain/me', k.tokens.accessToken)).status, 200);
  });

  await t.test('18. unauthenticated requests are rejected', async () => {
    for (const [method, url] of [['get', '/customer/me'], ['get', '/captain/me'], ['post', '/logout'], ['post', '/logout-all'], ['get', '/sessions']]) {
      const res = await call(method, url);
      assert.equal(res.status, 401, `${method} ${url}`);
      assert.equal(res.body.message, 'Authentication required');
    }
  });

  await t.test('19. invalid, expired, forged and stale JWTs are rejected', async () => {
    const c = await signIn('customer', customerMobile);
    const { sub, sid } = jwt.decode(c.tokens.accessToken);
    const sign = (claims, secret = env.JWT_ACCESS_SECRET, opts = {}) =>
      jwt.sign(claims, secret, { issuer: ISSUER, subject: sub, expiresIn: '5m', ...opts });

    const bad = {
      garbage: 'not-a-jwt',
      tampered: `${c.tokens.accessToken.slice(0, -4)}AAAA`,
      wrongSecret: sign({ role: 'customer', sid }, env.JWT_REFRESH_SECRET),
      expired: sign({ role: 'customer', sid }, env.JWT_ACCESS_SECRET, { expiresIn: -10 }),
      roleEscalation: sign({ role: 'captain', sid }),
      unknownSession: sign({ role: 'customer', sid: '00000000-0000-4000-8000-000000000000' }),
      noSession: sign({ role: 'customer' }),
    };
    for (const [name, token] of Object.entries(bad)) {
      const res = await get(name === 'roleEscalation' ? '/captain/me' : '/customer/me', token);
      assert.equal(res.status, 401, name);
    }

    await User.update({ isActive: false }, { where: { id: sub } });
    assert.equal((await get('/customer/me', c.tokens.accessToken)).status, 401, 'disabled account');
    await User.update({ isActive: true }, { where: { id: sub } });
    assert.equal((await get('/customer/me', c.tokens.accessToken)).status, 200);
  });

  await t.test('20. responses never contain secrets', () => {
    assert.ok(h.assertNoSecrets() > 80);
  });
});
