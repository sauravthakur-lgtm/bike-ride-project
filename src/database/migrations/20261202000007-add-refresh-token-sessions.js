module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TYPE token_revoke_reason AS ENUM
        ('rotated', 'logout', 'logout_all', 'session_revoked', 'reuse_detected', 'expired', 'account_disabled');

      -- family_id identifies a sign-in session; every rotated token keeps it.
      -- The temporary default gives any pre-existing rows their own family.
      ALTER TABLE refresh_tokens
        ADD COLUMN family_id UUID NOT NULL DEFAULT gen_random_uuid(),
        ADD COLUMN last_used_at TIMESTAMPTZ,
        ADD COLUMN revoked_reason token_revoke_reason;
      ALTER TABLE refresh_tokens ALTER COLUMN family_id DROP DEFAULT;

      UPDATE refresh_tokens SET revoked_reason = 'logout' WHERE revoked_at IS NOT NULL;
      ALTER TABLE refresh_tokens ADD CONSTRAINT refresh_tokens_revoked_reason_check
        CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL));

      CREATE INDEX refresh_tokens_family_id_idx ON refresh_tokens (family_id);
      CREATE INDEX refresh_tokens_active_user_idx ON refresh_tokens (user_id) WHERE revoked_at IS NULL;
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX refresh_tokens_active_user_idx;
      DROP INDEX refresh_tokens_family_id_idx;
      ALTER TABLE refresh_tokens
        DROP CONSTRAINT refresh_tokens_revoked_reason_check,
        DROP COLUMN revoked_reason,
        DROP COLUMN last_used_at,
        DROP COLUMN family_id;
      DROP TYPE token_revoke_reason;
    `);
  },
};
