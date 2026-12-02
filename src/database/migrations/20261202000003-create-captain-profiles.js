module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TYPE verification_status AS ENUM
        ('pending', 'under_review', 'verified', 'rejected', 'suspended');

      CREATE TABLE captain_profiles (
        id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id             UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        licence_number      VARCHAR(20) NOT NULL,
        licence_expiry      DATE NOT NULL,
        verification_status verification_status NOT NULL DEFAULT 'pending',
        verified_at         TIMESTAMPTZ,
        verified_by         UUID REFERENCES users (id) ON DELETE SET NULL,
        rejection_reason    VARCHAR(500),
        is_online           BOOLEAN NOT NULL DEFAULT FALSE,
        current_location    geography(Point, 4326),
        location_updated_at TIMESTAMPTZ,
        created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT captain_profiles_user_id_key UNIQUE (user_id),
        CONSTRAINT captain_profiles_licence_number_key UNIQUE (licence_number),
        CONSTRAINT captain_profiles_online_requires_verified
          CHECK (NOT is_online OR verification_status = 'verified')
      );

      CREATE INDEX captain_profiles_status_idx ON captain_profiles (verification_status);
      CREATE INDEX captain_profiles_location_idx
        ON captain_profiles USING GIST (current_location) WHERE is_online;
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query(
      'DROP TABLE captain_profiles; DROP TYPE verification_status;',
    );
  },
};
