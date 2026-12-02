// Captains can register before entering licence details (they are collected during
// onboarding), but a captain can never be verified without them.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE captain_profiles
        ALTER COLUMN licence_number DROP NOT NULL,
        ALTER COLUMN licence_expiry DROP NOT NULL,
        ADD CONSTRAINT captain_profiles_licence_pair
          CHECK ((licence_number IS NULL) = (licence_expiry IS NULL)),
        ADD CONSTRAINT captain_profiles_verified_requires_licence
          CHECK (verification_status <> 'verified' OR licence_number IS NOT NULL);
    `);
  },
  // Fails safely (no data change) if any profile has no licence.
  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE captain_profiles
        DROP CONSTRAINT captain_profiles_verified_requires_licence,
        DROP CONSTRAINT captain_profiles_licence_pair,
        ALTER COLUMN licence_number SET NOT NULL,
        ALTER COLUMN licence_expiry SET NOT NULL;
    `);
  },
};
