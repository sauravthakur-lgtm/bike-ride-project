const { ForeignKeyConstraintError, QueryTypes } = require('sequelize');
const env = require('../../config/env');
const { sequelize, User, CaptainProfile, OtpCode, RefreshToken } = require('../../database/models');

const DAY_MS = 86400000;
const LOCK_KEY = 'pahadiride:unverified-account-cleanup';
const CLEANABLE_ROLES = ['customer', 'captain'];

/**
 * Why an unverified-account candidate must be kept, or null if it may be deleted.
 * Deliberately conservative: anything an admin or the business has touched is kept.
 */
function getProtectionReason(account) {
  if (account.phoneVerifiedAt) return 'mobile_verified';
  if (!CLEANABLE_ROLES.includes(account.role)) return 'protected_role';
  if (!account.isActive) return 'disabled_by_admin';
  if (account.role === 'captain') {
    if (account.captainStatus === 'verified') return 'approved_captain';
    if (account.captainStatus && account.captainStatus !== 'pending') return 'captain_review_started';
  }
  // Vehicles would cascade-delete with the captain profile, so they protect the account.
  if (account.vehicleCount > 0) return 'has_vehicles';
  return null;
}

/**
 * Deletes customer and captain accounts whose mobile number was never verified and
 * that are older than UNVERIFIED_ACCOUNT_TTL_DAYS, together with their captain
 * profile, OTP records and sessions. Protected accounts are skipped with a reason.
 * Works in batches; each account is deleted in its own savepoint, so one blocked
 * account (e.g. a foreign key from a future table) never stops the rest.
 *
 * Returns counts only (never personal data):
 *   { status, dryRun, cutoff, scanned, deleted: { customer, captain }, skipped: { [reason]: n } }
 * status is 'completed' or 'already_running' (another run holds the lock).
 */
async function cleanupUnverifiedAccounts({
  ttlDays = env.UNVERIFIED_ACCOUNT_TTL_DAYS,
  batchSize = env.ACCOUNT_CLEANUP_BATCH_SIZE,
  dryRun = false,
  now = new Date(),
} = {}) {
  const cutoff = new Date(now.getTime() - ttlDays * DAY_MS);
  const result = { status: 'completed', dryRun, cutoff, scanned: 0, deleted: { customer: 0, captain: 0 }, skipped: {} };
  const skip = (reason) => {
    result.skipped[reason] = (result.skipped[reason] ?? 0) + 1;
  };
  let cursor = { createdAt: new Date(0), id: '00000000-0000-0000-0000-000000000000' };

  for (;;) {
    const batch = await sequelize.transaction(async (transaction) => {
      // Cluster-wide guard against overlapping runs (other processes or instances).
      const [{ locked }] = await sequelize.query('SELECT pg_try_advisory_xact_lock(hashtextextended(:key, 0)) AS locked', {
        replacements: { key: LOCK_KEY },
        type: QueryTypes.SELECT,
        transaction,
      });
      if (!locked) return null;

      // FOR UPDATE: a user verifying right now waits for (or is skipped by) this batch.
      const rows = await sequelize.query(
        `SELECT u.id, u.role, u.is_active, u.phone_verified_at, u.created_at,
                cp.verification_status AS captain_status,
                (SELECT count(*) FROM vehicles v WHERE v.captain_id = cp.id)::int AS vehicle_count
           FROM users u
           LEFT JOIN captain_profiles cp ON cp.user_id = u.id
          WHERE u.phone_verified_at IS NULL
            AND u.role IN ('customer', 'captain')
            AND u.created_at < :cutoff
            AND (u.created_at, u.id) > (:afterCreatedAt, :afterId)
          ORDER BY u.created_at, u.id
          LIMIT :limit
          FOR UPDATE OF u SKIP LOCKED`,
        {
          replacements: { cutoff, afterCreatedAt: cursor.createdAt, afterId: cursor.id, limit: batchSize },
          type: QueryTypes.SELECT,
          transaction,
        },
      );

      for (const row of rows) {
        result.scanned += 1;
        const reason = getProtectionReason({
          role: row.role,
          isActive: row.is_active,
          phoneVerifiedAt: row.phone_verified_at,
          captainStatus: row.captain_status,
          vehicleCount: row.vehicle_count,
        });
        if (reason) {
          skip(reason);
          continue;
        }
        if (dryRun) {
          result.deleted[row.role] += 1;
          continue;
        }
        try {
          await sequelize.transaction({ transaction }, async (savepoint) => {
            const options = { where: { userId: row.id }, transaction: savepoint };
            await OtpCode.destroy(options);
            await RefreshToken.destroy(options);
            await CaptainProfile.destroy(options);
            // Re-check the conditions in the DELETE itself.
            const removed = await User.destroy({ where: { id: row.id, phoneVerifiedAt: null }, transaction: savepoint });
            if (removed !== 1) throw new Error('state_changed');
          });
          result.deleted[row.role] += 1;
        } catch (err) {
          if (err instanceof ForeignKeyConstraintError) skip('referenced_by_other_records');
          else if (err.message === 'state_changed') skip('state_changed');
          else throw err;
        }
      }
      return rows;
    });

    if (batch === null) {
      // Only reported as overlap if this run had not started work yet.
      if (result.scanned === 0) result.status = 'already_running';
      break;
    }
    if (batch.length < batchSize) break;
    const last = batch[batch.length - 1];
    cursor = { createdAt: last.created_at, id: last.id };
  }
  return result;
}

/** One-line summary with counts only. */
function formatCleanupResult(r) {
  if (r.status === 'already_running') return 'Unverified account cleanup: skipped, another run is in progress';
  const skipped = Object.entries(r.skipped).map(([k, v]) => `${k}=${v}`).join(' ') || 'none';
  return `Unverified account cleanup${r.dryRun ? ' (dry run)' : ''}: scanned=${r.scanned} ` +
    `deleted customers=${r.deleted.customer} captains=${r.deleted.captain} skipped: ${skipped}`;
}

module.exports = { cleanupUnverifiedAccounts, getProtectionReason, formatCleanupResult };
