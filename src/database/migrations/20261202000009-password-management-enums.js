// Phase 2.1: password-reset OTPs and password-related session revocation.
// Adds enum values only; no table or data changes.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TYPE otp_purpose ADD VALUE IF NOT EXISTS 'password_reset';
      ALTER TYPE token_revoke_reason ADD VALUE IF NOT EXISTS 'password_changed';
      ALTER TYPE token_revoke_reason ADD VALUE IF NOT EXISTS 'password_reset';
    `);
  },
  // PostgreSQL cannot drop enum values, so each type is rebuilt without them.
  // This fails, changing nothing, if any row still uses one of the values.
  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      BEGIN;
      ALTER TYPE otp_purpose RENAME TO otp_purpose_old;
      CREATE TYPE otp_purpose AS ENUM ('customer_auth', 'captain_auth');
      ALTER TABLE otp_codes ALTER COLUMN purpose TYPE otp_purpose USING purpose::text::otp_purpose;
      DROP TYPE otp_purpose_old;

      ALTER TABLE refresh_tokens DROP CONSTRAINT refresh_tokens_revoked_reason_check;
      ALTER TYPE token_revoke_reason RENAME TO token_revoke_reason_old;
      CREATE TYPE token_revoke_reason AS ENUM
        ('rotated', 'logout', 'logout_all', 'session_revoked', 'reuse_detected', 'expired', 'account_disabled');
      ALTER TABLE refresh_tokens
        ALTER COLUMN revoked_reason TYPE token_revoke_reason USING revoked_reason::text::token_revoke_reason;
      DROP TYPE token_revoke_reason_old;
      ALTER TABLE refresh_tokens ADD CONSTRAINT refresh_tokens_revoked_reason_check
        CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL));
      COMMIT;
    `);
  },
};
