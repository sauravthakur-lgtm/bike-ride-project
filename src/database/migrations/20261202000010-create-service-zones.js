// Admin-managed service areas. Rides are only accepted inside active zones; there are none by default.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE service_zones (
        id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name       VARCHAR(100) NOT NULL CHECK (char_length(btrim(name)) >= 2),
        boundary   geography(MultiPolygon, 4326) NOT NULL,
        is_active  BOOLEAN NOT NULL DEFAULT FALSE,
        created_by UUID REFERENCES users (id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT service_zones_name_key UNIQUE (name),
        CONSTRAINT service_zones_boundary_valid CHECK (ST_IsValid(boundary::geometry))
      );
      CREATE INDEX service_zones_boundary_idx ON service_zones USING GIST (boundary);
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE service_zones;');
  },
};
