module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TYPE user_role AS ENUM ('customer', 'captain', 'admin');

      CREATE TABLE users (
        id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        full_name         VARCHAR(100) NOT NULL CHECK (char_length(btrim(full_name)) >= 2),
        phone             VARCHAR(13)  NOT NULL CHECK (phone ~ '^\\+91[6-9][0-9]{9}$'),
        email             VARCHAR(254) CHECK (email = lower(email)),
        password_hash     VARCHAR(100),
        role              user_role    NOT NULL DEFAULT 'customer',
        is_active         BOOLEAN      NOT NULL DEFAULT TRUE,
        phone_verified_at TIMESTAMPTZ,
        last_login_at     TIMESTAMPTZ,
        created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
        updated_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
        CONSTRAINT users_phone_key UNIQUE (phone),
        CONSTRAINT users_email_key UNIQUE (email)
      );

      CREATE INDEX users_role_idx ON users (role);
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE users; DROP TYPE user_role;');
  },
};
