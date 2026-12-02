// Runs against pahadiride_test_db only. Booking must be OFF unless explicitly enabled.
process.env.RIDE_BOOKING_ENABLED = 'false';
const h = require('./helpers');

const test = require('node:test');
const assert = require('node:assert/strict');
const env = require('../../src/config/env');
const { sequelize, Ride } = require('../../src/database/models');
const { setOtpProvider } = require('../../src/modules/auth/otpProviders');

test('ride booking is off unless RIDE_BOOKING_ENABLED=true', async (t) => {
  h.assertTestDatabase();
  await h.truncateAll();
  setOtpProvider(h.mockProvider);
  t.after(async () => {
    setOtpProvider(null);
    await h.truncateAll();
    await sequelize.close();
  });

  assert.equal(env.RIDE_BOOKING_ENABLED, false);
  const customer = await h.signIn('customer', h.newMobile(), { fullName: 'Early Bird' });
  const res = await h.api('post', '/rides', {
    token: customer.tokens.accessToken,
    body: {
      vehicleType: 'car',
      pickup: { latitude: 31.1048, longitude: 77.1734, address: 'The Mall, Shimla' },
      destination: { latitude: 31.1065, longitude: 77.198, address: 'Sanjauli, Shimla' },
    },
  });
  assert.equal(res.status, 503);
  assert.equal(res.body.message, 'Ride booking is not available yet');
  assert.equal(await Ride.count(), 0);
});
