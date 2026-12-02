const test = require('node:test');
const assert = require('node:assert/strict');
const { User, CaptainProfile, Vehicle } = require('../../src/database/models');

const userData = { fullName: 'Test User', phone: '+919816000000' };

test('user validation, password hashing and safe serialisation', async () => {
  await User.build(userData).validate();
  await assert.rejects(User.build({ ...userData, phone: '12345' }).validate());
  await assert.rejects(User.build({ ...userData, role: 'root' }).validate());

  const passwordHash = await User.hashPassword('correct-horse');
  assert.notEqual(passwordHash, 'correct-horse');
  const user = User.build({ ...userData, passwordHash });
  assert.equal(await user.verifyPassword('correct-horse'), true);
  assert.equal(await user.verifyPassword('wrong-horse'), false);
  assert.equal(user.toJSON().passwordHash, undefined);
  assert.throws(() => User.hashPassword('short'), RangeError);
});

test('unverified captains cannot be online', async () => {
  const captain = CaptainProfile.build({
    userId: '00000000-0000-4000-8000-000000000000',
    licenceNumber: 'HP0120200001',
    licenceExpiry: '2030-01-01',
    isOnline: true,
  });
  await assert.rejects(captain.validate(), /verified captains/);
});

test('vehicle registration normalisation and commercial gate', async () => {
  const data = {
    captainId: '00000000-0000-4000-8000-000000000000',
    type: 'bike',
    registrationNumber: 'hp-01 ab 1234',
    make: 'Hero',
    model: 'Splendor',
  };
  const vehicle = Vehicle.build(data);
  assert.equal(vehicle.registrationNumber, 'HP01AB1234');
  assert.equal(vehicle.isCommercialApproved, false);
  await vehicle.validate();
  await assert.rejects(Vehicle.build({ ...data, isCommercialApproved: true }).validate(), /Commercial approval/);
  await assert.rejects(Vehicle.build({ ...data, type: 'truck' }).validate());
});
