// Needs scripts/setup-db.sh and migrations applied to the test database.
const crypto = require('node:crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const env = require('../../src/config/env');
const app = require('../../src/app');
const { sequelize, User, CaptainProfile, Vehicle, RefreshToken } = require('../../src/database/models');

test('database integration', async (t) => {
  assert.equal(env.NODE_ENV, 'test', 'integration tests only run against the test database');
  t.after(() => sequelize.close());

  // Every case runs in a transaction that is rolled back.
  const inRollback = async (fn) => {
    const transaction = await sequelize.transaction();
    try {
      await fn(transaction);
    } finally {
      await transaction.rollback();
    }
  };
  const makeCaptain = async (transaction) => {
    const user = await User.create({ fullName: 'Cap Tain', phone: '+919816000001', role: 'captain' }, { transaction });
    return CaptainProfile.create(
      { userId: user.id, licenceNumber: 'HP0120200001', licenceExpiry: '2030-01-01' },
      { transaction },
    );
  };

  await t.test('readiness endpoint reports PostGIS', async () => {
    const res = await request(app).get('/api/v1/health/db').expect(200);
    assert.ok(res.body.data.postgis);
  });

  await t.test('models round-trip with associations and geography', () =>
    inRollback(async (transaction) => {
      const captain = await makeCaptain(transaction);
      await captain.update({ currentLocation: { type: 'Point', coordinates: [77.1734, 31.1048] } }, { transaction });
      await Vehicle.create(
        { captainId: captain.id, type: 'car', registrationNumber: 'HP01A1234', make: 'Maruti', model: 'Alto' },
        { transaction },
      );
      await RefreshToken.create(
        { userId: captain.userId, familyId: crypto.randomUUID(), tokenHash: 'a'.repeat(64), expiresAt: new Date(Date.now() + 60000) },
        { transaction },
      );

      const found = await CaptainProfile.findByPk(captain.id, { include: ['user', 'vehicles'], transaction });
      assert.equal(found.vehicles.length, 1);
      assert.equal(found.user.toJSON().passwordHash, undefined);
      assert.deepEqual(found.currentLocation.coordinates, [77.1734, 31.1048]);

      const [[near]] = await sequelize.query(
        `SELECT ST_DWithin(current_location, ST_MakePoint(77.17, 31.10)::geography, 2000) AS near
           FROM captain_profiles WHERE id = :id`,
        { replacements: { id: captain.id }, transaction },
      );
      assert.equal(near.near, true);
    }),
  );

  await t.test('unique phone is enforced', () =>
    inRollback(async (transaction) => {
      const data = { fullName: 'Dup User', phone: '+919816000002' };
      await User.create(data, { transaction });
      await assert.rejects(User.create(data, { transaction }), { name: 'SequelizeUniqueConstraintError' });
    }),
  );

  await t.test('database blocks unverified captains going online, bypassing models', () =>
    inRollback(async (transaction) => {
      const captain = await makeCaptain(transaction);
      await assert.rejects(
        sequelize.query('UPDATE captain_profiles SET is_online = TRUE WHERE id = :id', {
          replacements: { id: captain.id },
          transaction,
        }),
        /captain_profiles_online_requires_verified/,
      );
    }),
  );
});
