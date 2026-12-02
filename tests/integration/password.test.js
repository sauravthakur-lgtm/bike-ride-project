// Runs against pahadiride_test_db only (npm run test:integration sets NODE_ENV=test).
const h = require('./helpers'); // first: raises rate limits before the config loads

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const env = require('../../src/config/env');
const { sequelize, OtpCode, RefreshToken } = require('../../src/database/models');
const { setOtpProvider } = require('../../src/modules/auth/otpProviders');
const { createMsg91Provider } = require('../../src/modules/auth/otpProviders/msg91.provider');

const { sentOtps, mockProvider, newMobile, post, get, signIn, requestOtp, otherCode } = h;
const refreshStatus = async (session) => (await post('/refresh', { refreshToken: session.tokens.refreshToken })).status;

test('password management and SMS provider integration', async (t) => {
  h.assertTestDatabase();
  await h.truncateAll();
  setOtpProvider(mockProvider);
  t.after(async () => {
    setOtpProvider(null);
    await h.truncateAll();
    await sequelize.close();
  });

  const mobile = newMobile();
  let current;

  await t.test('customer sets a first password after OTP sign-up; other sessions are revoked', async () => {
    current = await signIn('customer', mobile, { fullName: 'Kiran Verma' });
    const other = await signIn('customer', mobile);
    assert.equal((await post('/customer/login', { mobile, password: 'pahadi-ride-9' })).status, 401, 'no password yet');

    for (const weak of ['short1', 'onlyletters', '12345678', `x${mobile.slice(-10)}`]) {
      const res = await post('/set-password', { newPassword: weak }, current.tokens.accessToken);
      assert.equal(res.status, 422, weak);
    }

    const res = await post('/set-password', { newPassword: 'pahadi-ride-9' }, current.tokens.accessToken);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.revokedOtherSessions, 1);
    assert.equal(await refreshStatus(other), 401, 'other session revoked');
    assert.equal((await get('/customer/me', current.tokens.accessToken)).status, 200, 'current session kept');

    assert.equal((await post('/set-password', { newPassword: 'another-pass-1' }, current.tokens.accessToken)).status, 409);
  });

  await t.test('customer logs in with the new password', async () => {
    const res = await post('/customer/login', { mobile, password: 'pahadi-ride-9' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.data.tokens.accessToken);
  });

  await t.test('set-password requires a signed-in customer', async () => {
    assert.equal((await post('/set-password', { newPassword: 'pahadi-ride-9' })).status, 401);
    const captainMobile = newMobile();
    assert.equal((await post('/captain/register', { fullName: 'Pending Captain', mobile: captainMobile })).status, 201);
    const captain = await signIn('captain', captainMobile);
    assert.equal((await post('/set-password', { newPassword: 'pahadi-ride-9' }, captain.tokens.accessToken)).status, 403);
  });

  await t.test('customer changes password: current password required, no reuse', async () => {
    const other = await signIn('customer', mobile);
    const change = (body) => post('/change-password', body, current.tokens.accessToken);

    const wrong = await change({ currentPassword: 'not-my-pass-1', newPassword: 'kullu-manali-7' });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.body.message, 'Current password is incorrect');
    assert.equal((await change({ newPassword: 'kullu-manali-7' })).status, 422, 'current password missing');
    const reuse = await change({ currentPassword: 'pahadi-ride-9', newPassword: 'pahadi-ride-9' });
    assert.equal(reuse.status, 422);
    assert.match(reuse.body.errors[0].message, /different/);
    assert.equal((await change({ currentPassword: 'pahadi-ride-9', newPassword: 'weak' })).status, 422);

    const ok = await change({ currentPassword: 'pahadi-ride-9', newPassword: 'kullu-manali-7' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.data.revokedOtherSessions >= 1);
    assert.equal(await refreshStatus(other), 401, 'other sessions revoked');
    assert.equal((await get('/customer/me', current.tokens.accessToken)).status, 200, 'current session kept');
    assert.equal((await post('/customer/login', { mobile, password: 'pahadi-ride-9' })).status, 401);
    assert.equal((await post('/customer/login', { mobile, password: 'kullu-manali-7' })).status, 200);

    const noPassword = await signIn('customer', newMobile(), { fullName: 'Otp Only' });
    const res = await post('/change-password', { currentPassword: 'x', newPassword: 'kullu-manali-7' }, noPassword.tokens.accessToken);
    assert.equal(res.status, 409);
    const revokedReasons = await RefreshToken.count({ where: { revokedReason: 'password_changed' } });
    assert.ok(revokedReasons >= 2);
  });

  await t.test('forgot password: no enumeration, purpose separation, reset, replay, revocation', async () => {
    const unknown = newMobile();
    assert.equal(await requestOtp('customer', unknown, '/forgot-password/request-otp'), undefined, 'no code for unknown numbers');
    const unverified = newMobile();
    await post('/customer/register', { fullName: 'Not Verified', mobile: unverified, password: 'pahadi-ride-9' });
    assert.equal(await requestOtp('customer', unverified, '/forgot-password/request-otp'), undefined, 'no code for unverified numbers');

    const before = await signIn('customer', mobile);

    // A sign-in OTP cannot reset a password ...
    const signInCode = await requestOtp('customer', mobile);
    const crossed = await post('/forgot-password/reset', { mobile, otp: signInCode, newPassword: 'shimla-hills-5' });
    assert.equal(crossed.status, 401);

    // ... and a reset OTP cannot sign in.
    const resetCode = await requestOtp('customer', mobile, '/forgot-password/request-otp');
    assert.match(resetCode, /^\d{6}$/);
    assert.equal((await post('/customer/verify-otp', { mobile, otp: resetCode })).status, 401);

    assert.equal((await post('/forgot-password/reset', { mobile, otp: otherCode(resetCode), newPassword: 'shimla-hills-5' })).status, 401);
    assert.equal((await post('/forgot-password/reset', { mobile, otp: resetCode, newPassword: 'weak' })).status, 422);

    const res = await post('/forgot-password/reset', { mobile, otp: resetCode, newPassword: 'shimla-hills-5' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.tokens, undefined, 'reset issues no tokens');
    assert.ok(res.body.data.revokedSessions >= 2);

    assert.equal((await post('/forgot-password/reset', { mobile, otp: resetCode, newPassword: 'other-hills-5' })).status, 401, 'OTP cannot be reused');
    assert.equal(await refreshStatus(before), 401, 'old sessions cannot refresh');
    assert.equal((await get('/customer/me', current.tokens.accessToken)).status, 401, 'every session revoked');
    assert.equal((await post('/customer/login', { mobile, password: 'kullu-manali-7' })).status, 401);
    assert.equal((await post('/customer/login', { mobile, password: 'shimla-hills-5' })).status, 200);

    const record = await OtpCode.findOne({ where: { mobile, purpose: 'password_reset' }, order: [['createdAt', 'DESC']] });
    assert.ok(record.consumedAt);
    assert.equal(record.attempts, 1, 'the wrong guess was counted');
    assert.equal(await RefreshToken.count({ where: { userId: before.user.id, revokedAt: null } }), 1, 'only the new login is active');
  });

  await t.test('captains can reset a password too', async () => {
    const captainMobile = newMobile();
    await post('/captain/register', { fullName: 'Reset Captain', mobile: captainMobile });
    await signIn('captain', captainMobile);
    const code = await requestOtp('captain', captainMobile, '/forgot-password/request-otp');
    assert.equal((await post('/forgot-password/reset', { mobile: captainMobile, otp: code, newPassword: 'dharamshala-3' })).status, 200);
    assert.equal((await post('/captain/login', { mobile: captainMobile, password: 'dharamshala-3' })).status, 200);
  });

  await t.test('missing MSG91 credentials return 503 and store nothing', async () => {
    setOtpProvider(createMsg91Provider({ authKey: '', templateId: '', flowUrl: 'https://msg91.test/flow' }));
    try {
      const target = newMobile();
      for (const url of ['/customer/request-otp', '/forgot-password/request-otp']) {
        const res = await post(url, { mobile: target });
        assert.equal(res.status, 503, url);
        assert.match(res.body.message, /not configured/);
      }
      assert.equal(await OtpCode.count({ where: { mobile: target } }), 0);
    } finally {
      setOtpProvider(mockProvider);
    }
  });

  await t.test('MSG91 adapter through the API with a stubbed HTTP endpoint (no SMS sent)', async () => {
    let captured;
    let reply = { status: 200, body: { type: 'success', message: 'req-1' } };
    const fetchImpl = async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify(reply.body), { status: reply.status });
    };
    setOtpProvider(createMsg91Provider({ authKey: 'stub-key', templateId: 'stub-template', flowUrl: 'https://msg91.test/flow', fetchImpl }));
    try {
      const target = newMobile();
      const ok = await post('/customer/request-otp', { mobile: target });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.data.delivery, 'msg91');
      assert.equal(ok.body.data.devOtp, undefined);
      const sent = JSON.parse(captured.init.body).recipients[0];
      assert.equal(sent.mobiles, target.slice(1));
      assert.match(sent.otp, /^\d{6}$/);

      reply = { status: 401, body: { type: 'error', message: 'Authentication failure' } };
      await h.clearOtpLimits(target);
      const failed = await post('/customer/request-otp', { mobile: target });
      assert.equal(failed.status, 502);
      const latest = await OtpCode.findOne({ where: { mobile: target }, order: [['createdAt', 'DESC']] });
      assert.ok(latest.invalidatedAt, 'an undelivered OTP is invalidated');
    } finally {
      setOtpProvider(mockProvider);
    }
  });

  await t.test('production never exposes development OTPs', () => {
    const run = (overrides) =>
      spawnSync(
        process.execPath,
        [
          '-e',
          `const app = require('./src/app');
           const server = app.listen(0, async () => {
             const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/auth/customer/request-otp', {
               method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mobile: '9816000999' }) });
             console.log(JSON.stringify({ status: res.status, body: await res.json() }));
             process.exit(0);
           });`,
        ],
        // Points the production-mode child at the TEST database only.
        { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, ...overrides, DB_NAME: env.DB_NAME_TEST }, encoding: 'utf8' },
      );

    const refused = run({ NODE_ENV: 'production', OTP_PROVIDER: 'development' });
    assert.notEqual(refused.status, 0, 'production refuses the development provider');
    assert.match(refused.stderr, /OTP_PROVIDER=development is not allowed in production/);

    const none = run({ NODE_ENV: 'production', OTP_PROVIDER: 'none' });
    assert.equal(none.status, 0, none.stderr);
    const out = JSON.parse(none.stdout.trim().split('\n').pop());
    assert.equal(out.status, 503);
    assert.equal(out.body.devOtp, undefined);
    assert.equal(out.body.data, undefined);

    const msg91 = run({ NODE_ENV: 'production', OTP_PROVIDER: 'msg91', MSG91_AUTH_KEY: '', MSG91_TEMPLATE_ID: '' });
    const out91 = JSON.parse(msg91.stdout.trim().split('\n').pop());
    assert.equal(out91.status, 503);
    assert.match(out91.body.message, /not configured/);
  });

  await t.test('responses never contain secrets', () => {
    assert.ok(h.assertNoSecrets() > 40);
    assert.ok(sentOtps.size > 0);
  });
});
