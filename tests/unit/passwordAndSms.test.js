const test = require('node:test');
const assert = require('node:assert/strict');

const otp = require('../../src/modules/auth/otp.service');
const schemas = require('../../src/modules/auth/auth.validation');
const { createMsg91Provider } = require('../../src/modules/auth/otpProviders/msg91.provider');
const { createDevelopmentProvider } = require('../../src/modules/auth/otpProviders/development.provider');

const MOBILE = '+919816012345';
const valid = (schema, value) => !schema.validate(value).error;

test('new-password policy', () => {
  for (const ok of ['pahadi-ride-9', 'Shimla2026', 'kullu manali 7', 'देवभूमि2026']) {
    assert.ok(valid(schemas.setPassword, { newPassword: ok }), ok);
  }
  for (const bad of ['short1', 'onlyletters', '1234567890', 'aaaaaaaa', `${'a'.repeat(70)}11é`, '']) {
    assert.ok(!valid(schemas.setPassword, { newPassword: bad }), bad);
  }
  assert.ok(!valid(schemas.changePassword, { newPassword: 'pahadi-ride-9' }), 'current password required');
  assert.ok(valid(schemas.changePassword, { currentPassword: 'x', newPassword: 'pahadi-ride-9' }));
  assert.ok(!valid(schemas.resetPassword, { mobile: MOBILE, otp: '12345', newPassword: 'pahadi-ride-9' }));
  assert.ok(valid(schemas.resetPassword, { mobile: '9816012345', otp: '123456', newPassword: 'pahadi-ride-9' }));
  const { value } = schemas.resetPassword.validate({ mobile: '9816012345', otp: '123456', newPassword: 'pahadi-ride-9', role: 'admin' }, { stripUnknown: true });
  assert.deepEqual(Object.keys(value).sort(), ['mobile', 'newPassword', 'otp']);
});

test('OTP purposes are separated: a sign-in code cannot pass as a reset code', () => {
  const record = (purpose) => ({ mobile: MOBILE, purpose, otpHash: otp.hashOtp({ mobile: MOBILE, purpose, otp: '123456' }) });
  assert.notEqual(record('password_reset').otpHash, record('customer_auth').otpHash);
  assert.equal(otp.otpMatches(record('password_reset'), '123456'), true);
  // A record checked under the wrong purpose never matches.
  assert.equal(otp.otpMatches({ ...record('customer_auth'), purpose: 'password_reset' }, '123456'), false);
});

const jsonResponse = (status, body) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function msg91(overrides = {}) {
  const calls = [];
  const fetchImpl = overrides.fetchImpl ?? (async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(200, { type: 'success', message: 'request-id' });
  });
  const provider = createMsg91Provider({
    authKey: 'test-auth-key',
    templateId: 'test-template',
    flowUrl: 'https://msg91.test/api/v5/flow',
    ...overrides,
    fetchImpl,
  });
  return { provider, calls };
}

test('MSG91 without credentials is unavailable and never calls the API', async () => {
  for (const missing of [{ authKey: '' }, { templateId: '' }]) {
    const { provider, calls } = msg91(missing);
    assert.equal(provider.isAvailable(), false);
    assert.match(provider.unavailableMessage, /not configured/);
    await assert.rejects(provider.send({ mobile: MOBILE, otp: '123456' }), { code: 'not_configured' });
    assert.equal(calls.length, 0);
  }
});

test('MSG91 request: OTP in the JSON body only, key in a header, number without "+"', async () => {
  const { provider, calls } = msg91({ senderId: 'PAHADI', otpVariable: 'code' });
  assert.equal(provider.isAvailable(), true);
  assert.deepEqual(await provider.send({ mobile: MOBILE, otp: '654321' }), { delivered: true });
  const [{ url, init }] = calls;
  assert.equal(url, 'https://msg91.test/api/v5/flow');
  assert.ok(!url.includes('654321') && !url.includes('test-auth-key'));
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.authkey, 'test-auth-key');
  assert.deepEqual(JSON.parse(init.body), {
    template_id: 'test-template',
    short_url: '0',
    sender: 'PAHADI',
    recipients: [{ mobiles: '919816012345', code: '654321' }],
  });
});

test('MSG91 failures are errors, never reported as delivered, and leak no secrets', async () => {
  const cases = {
    http_401: async () => jsonResponse(401, { type: 'error', message: 'Authentication failure' }),
    http_200: async () => jsonResponse(200, { type: 'error', message: 'Template not approved' }),
    http_502: async () => jsonResponse(502, '<html>Bad gateway</html>'),
    network_error: async () => {
      throw new TypeError('fetch failed');
    },
    timeout: (url, init) =>
      new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
  };
  for (const [code, fetchImpl] of Object.entries(cases)) {
    const { provider } = msg91({ fetchImpl, timeoutMs: 20 });
    const err = await provider.send({ mobile: MOBILE, otp: '654321' }).then(
      () => assert.fail(`${code}: should not resolve`),
      (e) => e,
    );
    assert.equal(err.name, 'OtpDeliveryError', code);
    assert.equal(err.code, code);
    assert.ok(!err.message.includes('654321') && !err.message.includes('test-auth-key'), code);
  }
});

test('development provider is unavailable in production and never echoes codes there', async () => {
  const prod = createDevelopmentProvider({ nodeEnv: 'production' });
  assert.equal(prod.isAvailable(), false);
  assert.equal((await prod.send({ otp: '123456' })).devOtp, undefined);
  assert.equal((await createDevelopmentProvider({ nodeEnv: 'test' }).send({ otp: '123456' })).devOtp, undefined);
  assert.equal((await createDevelopmentProvider({ nodeEnv: 'development' }).send({ otp: '123456' })).devOtp, '123456');
});
