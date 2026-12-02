// Shared integration-test helpers. Require this FIRST in every integration test file:
// it raises rate limits before the configuration loads so suites are not throttled.
process.env.AUTH_RATE_LIMIT_MAX_REQUESTS = '100000';
process.env.RATE_LIMIT_MAX = '100000';

const assert = require('node:assert/strict');
const request = require('supertest');
const env = require('../../src/config/env');
const app = require('../../src/app');
const { sequelize } = require('../../src/database/models');

/** Refuses to continue unless connected to the test database. */
function assertTestDatabase() {
  assert.equal(env.NODE_ENV, 'test', 'integration tests must run with NODE_ENV=test');
  assert.equal(sequelize.config.database, env.DB_NAME_TEST, 'integration tests must use the test database');
}

const truncateAll = () => {
  assertTestDatabase();
  return sequelize.query(
    'TRUNCATE ride_status_events, rides, service_zones, otp_codes, refresh_tokens, vehicles, captain_profiles, users CASCADE',
  );
};

// Mock delivery: captures OTPs instead of sending SMS.
const sentOtps = new Map();
const mockProvider = {
  name: 'mock',
  isAvailable: () => true,
  async send({ mobile, otp }) {
    sentOtps.set(mobile, otp);
    return { delivered: true };
  },
};

const responses = [];
let seq = 0;
const newMobile = () => `+91980000${String((seq += 1)).padStart(4, '0')}`;

async function call(method, url, { body, token } = {}) {
  let req = request(app)[method](`/api/v1/auth${url}`);
  if (token) req = req.set('Authorization', `Bearer ${token}`);
  const res = await (body === undefined ? req : req.send(body));
  responses.push(res);
  return res;
}
/** Any /api/v1 endpoint (path without the prefix); responses are recorded for assertNoSecrets. */
async function api(method, path, { body, token } = {}) {
  let req = request(app)[method](`/api/v1${path}`);
  if (token) req = req.set('Authorization', `Bearer ${token}`);
  const res = await (body === undefined ? req : req.send(body));
  responses.push(res);
  return res;
}
const post = (url, body, token) => call('post', url, { body, token });
const get = (url, token) => call('get', url, { token });

// Moves earlier OTPs outside the cooldown and hourly windows.
const clearOtpLimits = (mobile) =>
  sequelize.query("UPDATE otp_codes SET created_at = created_at - interval '2 hours' WHERE mobile = :mobile", {
    replacements: { mobile },
  });

/** Requests an OTP (sign-in by default) and returns the code the mock provider received, if any. */
async function requestOtp(role, mobile, path = `/${role}/request-otp`) {
  await clearOtpLimits(mobile);
  sentOtps.delete(mobile);
  const res = await post(path, { mobile });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return sentOtps.get(mobile);
}

async function signIn(role, mobile, extra = {}) {
  const code = await requestOtp(role, mobile);
  assert.ok(code, 'an OTP should have been delivered');
  const res = await post(`/${role}/verify-otp`, { mobile, otp: code, ...extra });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  return res.body.data;
}

const otherCode = (code) => (code === '000000' ? '111111' : '000000');

/** Fails if any recorded response contains secret fields, bcrypt hashes, OTPs or internals. */
function assertNoSecrets() {
  const forbidden = new Set(['password', 'passwordHash', 'password_hash', 'currentPassword', 'newPassword', 'otp', 'otpHash', 'otp_hash', 'tokenHash', 'token_hash', 'devOtp']);
  const walk = (value, where) => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      assert.ok(!forbidden.has(key), `${where} returned "${key}"`);
      walk(child, where);
    }
  };
  const otps = [...sentOtps.values()];
  for (const res of responses) {
    const where = `${res.req.method} ${res.req.path}`;
    walk(res.body, where);
    const text = JSON.stringify(res.body);
    assert.ok(!/\$2[aby]\$\d\d\$/.test(text), `${where} leaked a bcrypt hash`);
    for (const code of otps) assert.ok(!text.includes(`"${code}"`), `${where} leaked an OTP`);
    assert.ok(!/SELECT|INSERT|sequelize|at .*\.js:\d+/i.test(text), `${where} leaked internals`);
  }
  return responses.length;
}

module.exports = {
  app,
  assertTestDatabase,
  truncateAll,
  sentOtps,
  mockProvider,
  responses,
  newMobile,
  call,
  api,
  post,
  get,
  clearOtpLimits,
  requestOtp,
  signIn,
  otherCode,
  assertNoSecrets,
};
