module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TYPE vehicle_type AS ENUM ('bike', 'scooty', 'car');

      CREATE TABLE vehicles (
        id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        captain_id             UUID NOT NULL REFERENCES captain_profiles (id) ON DELETE CASCADE,
        type                   vehicle_type NOT NULL,
        registration_number    VARCHAR(11) NOT NULL
          CHECK (registration_number ~ '^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$'),
        make                   VARCHAR(50) NOT NULL,
        model                  VARCHAR(50) NOT NULL,
        color                  VARCHAR(30),
        manufacture_year       SMALLINT CHECK (manufacture_year BETWEEN 1990 AND 2100),
        verification_status    verification_status NOT NULL DEFAULT 'pending',
        verified_at            TIMESTAMPTZ,
        verified_by            UUID REFERENCES users (id) ON DELETE SET NULL,
        rejection_reason       VARCHAR(500),
        insurance_expiry       DATE,
        permit_number          VARCHAR(50),
        permit_expiry          DATE,
        is_commercial_approved BOOLEAN NOT NULL DEFAULT FALSE,
        is_active              BOOLEAN NOT NULL DEFAULT TRUE,
        created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT vehicles_registration_number_key UNIQUE (registration_number),
        -- Expiry dates are time-dependent and must also be checked at ride-matching time.
        CONSTRAINT vehicles_commercial_requirements CHECK (
          NOT is_commercial_approved OR (
            verification_status = 'verified'
            AND insurance_expiry IS NOT NULL
            AND permit_number IS NOT NULL
            AND permit_expiry IS NOT NULL
          )
        )
      );

      CREATE INDEX vehicles_captain_id_idx ON vehicles (captain_id);
      CREATE INDEX vehicles_type_status_idx ON vehicles (type, verification_status);
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE vehicles; DROP TYPE vehicle_type;');
  },
};
