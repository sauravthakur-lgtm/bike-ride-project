module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TYPE otp_purpose AS ENUM ('customer_auth', 'captain_auth');

      CREATE TABLE otp_codes (
        id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        -- Null when the number has no eligible account yet (sign-up) or is not eligible.
        user_id        UUID REFERENCES users (id) ON DELETE CASCADE,
        mobile         VARCHAR(13) NOT NULL CHECK (mobile ~ '^\\+91[6-9][0-9]{9}$'),
        purpose        otp_purpose NOT NULL,
        -- HMAC-SHA256 hex digest bound to mobile and purpose; the OTP itself is never stored.
        otp_hash       CHAR(64) NOT NULL CHECK (otp_hash ~ '^[0-9a-f]{64}$'),
        expires_at     TIMESTAMPTZ NOT NULL,
        consumed_at    TIMESTAMPTZ,
        invalidated_at TIMESTAMPTZ,
        attempts       SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE INDEX otp_codes_lookup_idx ON otp_codes (mobile, purpose, created_at DESC);
      CREATE INDEX otp_codes_user_id_idx ON otp_codes (user_id);
      CREATE INDEX otp_codes_expires_at_idx ON otp_codes (expires_at);
      -- At most one usable OTP per number and purpose.
      CREATE UNIQUE INDEX otp_codes_one_active_idx ON otp_codes (mobile, purpose)
        WHERE consumed_at IS NULL AND invalidated_at IS NULL;
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE otp_codes; DROP TYPE otp_purpose;');
  },
};
