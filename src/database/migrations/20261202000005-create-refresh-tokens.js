module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE refresh_tokens (
        id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id        UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        -- SHA-256 hex digest; the raw token is never stored.
        token_hash     CHAR(64) NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
        expires_at     TIMESTAMPTZ NOT NULL,
        revoked_at     TIMESTAMPTZ,
        replaced_by_id UUID REFERENCES refresh_tokens (id) ON DELETE SET NULL,
        user_agent     VARCHAR(255),
        ip_address     INET,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT refresh_tokens_token_hash_key UNIQUE (token_hash)
      );

      CREATE INDEX refresh_tokens_user_id_idx ON refresh_tokens (user_id);
      CREATE INDEX refresh_tokens_expires_at_idx ON refresh_tokens (expires_at);
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE refresh_tokens;');
  },
};
