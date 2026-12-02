const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const bcrypt = require('bcrypt');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const env = require('../../src/config/env');
const otp = require('../../src/modules/auth/otp.service');
const tokens = require('../../src/modules/auth/token.service');
const { createDevelopmentProvider } = require('../../src/modules/auth/otpProviders/development.provider');
const disabledProvider = require('../../src/modules/auth/otpProviders/disabled.provider');
const { signAccessToken, verifyAccessToken, ISSUER } = require('../../src/utils/jwt');
const { normalizeMobile } = require('../../src/utils/mobile');
const { authorizeRoles, requireVerifiedMobile, requireApprovedCaptain } = require('../../src/middleware/auth.middleware');
const { createRateLimiter } = require('../../src/middleware/rateLimit.middleware');
const { User } = require('../../src/database/models');

const MOBILE = '+919816012345';
const ids = { userId: crypto.randomUUID(), sessionId: crypto.randomUUID() };

test('mobile numbers are normalised to +91XXXXXXXXXX', () => {
  for (const input of ['9816012345', '+91 98160 12345', '919816012345', '09816012345', '0091-98160-12345']) {
    assert.equal(normalizeMobile(input), MOBILE, input);
  }
  for (const input of ['5816012345', '98160123', '+1 9816012345', '', null]) assert.equal(normalizeMobile(input), null);
});

test('OTP generation is 6 random digits', () => {
  const codes = Array.from({ length: 500 }, otp.generateOtp);
  assert.ok(codes.every((c) => /^\d{6}$/.test(c)));
  assert.ok(new Set(codes).size > 490);
});

test('OTP hashing is keyed, bound to number and purpose, and verifiable', () => {
  const record = { mobile: MOBILE, purpose: 'customer_auth', otpHash: otp.hashOtp({ mobile: MOBILE, purpose: 'customer_auth', otp: '123456' }) };
  assert.match(record.otpHash, /^[0-9a-f]{64}$/);
  assert.notEqual(record.otpHash, crypto.createHash('sha256').update('123456').digest('hex'));
  assert.notEqual(record.otpHash, otp.hashOtp({ mobile: MOBILE, purpose: 'captain_auth', otp: '123456' }));
  assert.notEqual(record.otpHash, otp.hashOtp({ mobile: '+919816012346', purpose: 'customer_auth', otp: '123456' }));
  assert.equal(otp.otpMatches(record, '123456'), true);
  assert.equal(otp.otpMatches(record, '123457'), false);
});

test('OTP expiry, consumption and attempt limits', () => {
  const now = new Date();
  const fresh = () => ({ attempts: 0, consumedAt: null, invalidatedAt: null, expiresAt: new Date(now.getTime() + 60000) });
  assert.equal(otp.isOtpUsable(fresh(), now), true);
  assert.equal(otp.isOtpUsable({ ...fresh(), expiresAt: new Date(now.getTime() - 1) }, now), false);
  assert.equal(otp.isOtpUsable({ ...fresh(), consumedAt: now }, now), false);

  const record = fresh();
  for (let i = 1; i < 3; i += 1) {
    otp.recordFailedAttempt(record, 3, now);
    assert.equal(record.invalidatedAt, null);
  }
  otp.recordFailedAttempt(record, 3, now);
  assert.equal(record.attempts, 3);
  assert.equal(record.invalidatedAt, now);
  assert.equal(otp.isOtpUsable(record, now, 3), false);
});

test('password hashing uses the configured bcrypt cost and constant-time failures', async () => {
  const hash = await User.hashPassword('correct-horse');
  assert.equal(bcrypt.getRounds(hash), env.BCRYPT_SALT_ROUNDS);
  assert.equal(await User.build({ passwordHash: hash }).verifyPassword('correct-horse'), true);
  assert.equal(await User.build({}).verifyPassword('anything'), false);
  assert.equal(await User.verifyDummyPassword('anything'), false);
});

test('access tokens carry user, role and session and are strictly verified', () => {
  const token = signAccessToken({ ...ids, role: 'customer' });
  const payload = verifyAccessToken(token);
  assert.equal(payload.sub, ids.userId);
  assert.equal(payload.role, 'customer');
  assert.equal(payload.sid, ids.sessionId);
  assert.ok(payload.exp > payload.iat);

  const [h, p, s] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ ...payload, role: 'admin' })).toString('base64url');
  assert.throws(() => verifyAccessToken(`${h}.${forged}.${s}`));
  const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${p}.`;
  assert.throws(() => verifyAccessToken(none));
  const claims = { role: 'customer', sid: ids.sessionId };
  assert.throws(() => verifyAccessToken(jwt.sign(claims, env.JWT_REFRESH_SECRET, { issuer: ISSUER, subject: ids.userId })));
  assert.throws(() => verifyAccessToken(jwt.sign(claims, env.JWT_ACCESS_SECRET, { issuer: ISSUER, subject: ids.userId, expiresIn: -1 })));
  assert.throws(() => verifyAccessToken(jwt.sign(claims, env.JWT_ACCESS_SECRET, { issuer: 'someone-else', subject: ids.userId })));
});

test('refresh tokens are random, and only a keyed hash is stored', () => {
  const a = tokens.generateRefreshToken();
  const b = tokens.generateRefreshToken();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
  assert.match(tokens.hashRefreshToken(a), /^[0-9a-f]{64}$/);
  assert.equal(tokens.hashRefreshToken(a), tokens.hashRefreshToken(a));
  assert.notEqual(tokens.hashRefreshToken(a), crypto.createHash('sha256').update(a).digest('hex'));
});

test('refresh-token rotation decisions', () => {
  const now = new Date();
  const later = new Date(now.getTime() + 60000);
  assert.equal(tokens.evaluateRefreshRecord(null, now), 'invalid');
  assert.equal(tokens.evaluateRefreshRecord({ revokedAt: null, expiresAt: later }, now), 'valid');
  assert.equal(tokens.evaluateRefreshRecord({ revokedAt: null, expiresAt: now }, now), 'expired');
  assert.equal(tokens.evaluateRefreshRecord({ revokedAt: now, revokedReason: 'rotated', expiresAt: later }, now), 'reuse');
  assert.equal(tokens.evaluateRefreshRecord({ revokedAt: now, revokedReason: 'logout', expiresAt: later }, now), 'revoked');
});

test('role, mobile-verification and captain-approval middleware', () => {
  const run = (mw, user) => {
    let result;
    mw({ user }, {}, (err) => {
      result = err ? err.status : 'next';
    });
    return result;
  };
  const customer = { role: 'customer', phoneVerifiedAt: new Date() };
  const captain = (status) => ({ role: 'captain', phoneVerifiedAt: new Date(), captainProfile: { verificationStatus: status } });

  assert.equal(run(authorizeRoles('customer'), customer), 'next');
  assert.equal(run(authorizeRoles('captain'), customer), 403);
  assert.equal(run(authorizeRoles('customer'), undefined), 401);
  assert.equal(run(requireVerifiedMobile, { ...customer, phoneVerifiedAt: null }), 403);
  assert.equal(run(requireApprovedCaptain, captain('verified')), 'next');
  for (const status of ['pending', 'under_review', 'rejected', 'suspended']) {
    assert.equal(run(requireApprovedCaptain, captain(status)), 403, status);
  }
  assert.equal(run(requireApprovedCaptain, customer), 403);
});

test('OTP providers never fake delivery', async () => {
  assert.equal(disabledProvider.isAvailable(), false);
  await assert.rejects(disabledProvider.send({ otp: '123456' }));
  const result = await createDevelopmentProvider({ nodeEnv: env.NODE_ENV }).send({ mobile: MOBILE, otp: '123456' });
  assert.equal(result.delivered, false);
  assert.equal(result.devOtp, env.NODE_ENV === 'development' ? '123456' : undefined);
});

test('production configuration refuses unsafe auth settings', () => {
  const load = (overrides) =>
    spawnSync(process.execPath, ['-e', "require('./src/config/env')"], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, ...overrides },
      encoding: 'utf8',
    });
  const dev = load({ NODE_ENV: 'production', OTP_PROVIDER: 'development' });
  assert.notEqual(dev.status, 0);
  assert.match(dev.stderr, /OTP_PROVIDER=development is not allowed in production/);
  const missing = load({ OTP_HASH_SECRET: '' });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /OTP_HASH_SECRET/);
  const shared = load({ OTP_HASH_SECRET: env.JWT_ACCESS_SECRET });
  assert.match(shared.stderr, /OTP_HASH_SECRET must differ/);
  assert.ok(!shared.stderr.includes(env.JWT_ACCESS_SECRET), 'secret value must not be printed');
  assert.equal(load({ NODE_ENV: 'production', OTP_PROVIDER: 'none' }).status, 0);
});

test('rate limiter returns the standard error format', async () => {
  const probe = express();
  probe.use(createRateLimiter({ windowMs: 60000, limit: 2, message: 'Slow down' }));
  probe.get('/', (req, res) => res.json({ ok: true }));
  await request(probe).get('/').expect(200);
  await request(probe).get('/').expect(200);
  await request(probe).get('/').expect(429, { success: false, message: 'Slow down' });
});
