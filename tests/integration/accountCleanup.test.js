// Runs against pahadiride_test_db only (npm run test:integration sets NODE_ENV=test).
const h = require('./helpers');

const test = require('node:test');
const assert = require('node:assert/strict');

const env = require('../../src/config/env');
const { sequelize, User, CaptainProfile, Vehicle, OtpCode, RefreshToken } = require('../../src/database/models');
const { cleanupUnverifiedAccounts } = require('../../src/modules/users/unverifiedAccountCleanup.service');

const DAY_MS = 86400000;
const REF_TABLE = 'cleanup_test_references';

test('unverified account cleanup', async (t) => {
  h.assertTestDatabase();
  await h.truncateAll();
  await sequelize.query(`DROP TABLE IF EXISTS ${REF_TABLE}`);
  // Stands in for a future business table (e.g. rides) that must block deletion.
  await sequelize.query(`CREATE TABLE ${REF_TABLE} (user_id UUID NOT NULL REFERENCES users (id))`);
  t.after(async () => {
    await sequelize.query(`DROP TABLE IF EXISTS ${REF_TABLE}`);
    await h.truncateAll();
    await sequelize.close();
  });

  const expired = new Date(Date.now() - (env.UNVERIFIED_ACCOUNT_TTL_DAYS + 1) * DAY_MS);
  let licence = 0;
  async function makeAccount({ role = 'customer', verified = false, createdAt = expired, isActive = true, captainStatus, vehicle } = {}) {
    const user = await User.create({
      fullName: 'Cleanup Test',
      phone: h.newMobile(),
      role,
      isActive,
      phoneVerifiedAt: verified ? new Date() : null,
    });
    await sequelize.query('UPDATE users SET created_at = :createdAt WHERE id = :id', { replacements: { createdAt, id: user.id } });
    if (role === 'captain') {
      licence += 1;
      const profile = await CaptainProfile.create({
        userId: user.id,
        licenceNumber: `HP01202000${String(licence).padStart(5, '0')}`,
        licenceExpiry: '2031-01-01',
        verificationStatus: captainStatus ?? 'pending',
        verifiedAt: captainStatus === 'verified' ? new Date() : null,
      });
      if (vehicle) {
        await Vehicle.create({ captainId: profile.id, type: 'bike', registrationNumber: vehicle, make: 'Hero', model: 'Splendor' });
      }
    }
    return user;
  }

  const doomedCustomer = await makeAccount();
  const doomedCaptain = await makeAccount({ role: 'captain' });
  const kept = {
    recent: await makeAccount({ createdAt: new Date() }),
    verifiedCustomer: await makeAccount({ verified: true }),
    verifiedCaptain: await makeAccount({ role: 'captain', verified: true }),
    approvedCaptain: await makeAccount({ role: 'captain', captainStatus: 'verified' }),
    reviewedCaptain: await makeAccount({ role: 'captain', captainStatus: 'under_review' }),
    captainWithVehicle: await makeAccount({ role: 'captain', vehicle: 'HP01AB1234' }),
    disabled: await makeAccount({ isActive: false }),
    referenced: await makeAccount(),
  };
  await sequelize.query(`INSERT INTO ${REF_TABLE} (user_id) VALUES (:id)`, { replacements: { id: kept.referenced.id } });

  // Related rows that must go with the deleted accounts.
  await OtpCode.create({
    userId: doomedCustomer.id,
    mobile: doomedCustomer.phone,
    purpose: 'customer_auth',
    otpHash: 'a'.repeat(64),
    expiresAt: new Date(),
  });
  await RefreshToken.create({
    userId: doomedCaptain.id,
    familyId: '11111111-1111-4111-8111-111111111111',
    tokenHash: 'b'.repeat(64),
    expiresAt: new Date(Date.now() + DAY_MS),
  });

  const exists = async (user) => (await User.count({ where: { id: user.id } })) === 1;
  const expectedSkipped = {
    approved_captain: 1,
    captain_review_started: 1,
    has_vehicles: 1,
    disabled_by_admin: 1,
    referenced_by_other_records: 1,
  };

  await t.test('dry run reports without deleting', async () => {
    const result = await cleanupUnverifiedAccounts({ dryRun: true });
    assert.equal(result.status, 'completed');
    assert.deepEqual(result.deleted, { customer: 2, captain: 1 }, 'the FK-referenced account only fails on a real delete');
    assert.ok(await exists(doomedCustomer));
    assert.ok(await exists(doomedCaptain));
  });

  await t.test('overlapping runs are prevented across connections', async () => {
    await sequelize.transaction(async (transaction) => {
      await sequelize.query("SELECT pg_advisory_xact_lock(hashtextextended('pahadiride:unverified-account-cleanup', 0))", { transaction });
      const result = await cleanupUnverifiedAccounts();
      assert.equal(result.status, 'already_running');
      assert.equal(result.scanned, 0);
    });
    assert.ok(await exists(doomedCustomer), 'nothing deleted while another run held the lock');
  });

  await t.test('expired unverified accounts are deleted with their related records; protected ones are kept', async () => {
    const result = await cleanupUnverifiedAccounts({ batchSize: 2 }); // small batches exercise pagination
    assert.equal(result.status, 'completed');
    assert.deepEqual(result.deleted, { customer: 1, captain: 1 });
    assert.deepEqual(result.skipped, expectedSkipped);
    assert.equal(result.scanned, 7);

    assert.equal(await exists(doomedCustomer), false);
    assert.equal(await exists(doomedCaptain), false);
    assert.equal(await CaptainProfile.count({ where: { userId: doomedCaptain.id } }), 0);
    assert.equal(await OtpCode.count({ where: { userId: doomedCustomer.id } }), 0);
    assert.equal(await RefreshToken.count({ where: { userId: doomedCaptain.id } }), 0);

    for (const [name, user] of Object.entries(kept)) assert.ok(await exists(user), `${name} kept`);
    assert.equal(await Vehicle.count(), 1);
  });

  await t.test('a second run finds nothing more to delete', async () => {
    const result = await cleanupUnverifiedAccounts();
    assert.deepEqual(result.deleted, { customer: 0, captain: 0 });
    assert.deepEqual(result.skipped, expectedSkipped);
  });
});
