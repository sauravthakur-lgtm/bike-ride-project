// Who reviewed a captain or vehicle and when (approval or rejection), and captain presence.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE captain_profiles
        ADD COLUMN reviewed_by UUID REFERENCES users (id) ON DELETE SET NULL,
        ADD COLUMN reviewed_at TIMESTAMPTZ,
        ADD COLUMN last_seen_at TIMESTAMPTZ;
      ALTER TABLE vehicles
        ADD COLUMN reviewed_by UUID REFERENCES users (id) ON DELETE SET NULL,
        ADD COLUMN reviewed_at TIMESTAMPTZ;
      CREATE INDEX captain_profiles_online_seen_idx ON captain_profiles (last_seen_at) WHERE is_online;
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX captain_profiles_online_seen_idx;
      ALTER TABLE vehicles DROP COLUMN reviewed_at, DROP COLUMN reviewed_by;
      ALTER TABLE captain_profiles DROP COLUMN last_seen_at, DROP COLUMN reviewed_at, DROP COLUMN reviewed_by;
    `);
  },
};
