// Versioned, admin-managed pricing per vehicle type (global or per service zone), with an audit trail.
// Rate values are immutable once created: a change is a new version, so quotes and rides keep the
// exact pricing they were calculated with.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      -- Trusted, admin-set hill classification (multiplier applies to routes starting or ending in such zones).
      ALTER TABLE service_zones ADD COLUMN hill_pricing BOOLEAN NOT NULL DEFAULT FALSE;

      CREATE TABLE pricing_configs (
        id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        vehicle_type              vehicle_type NOT NULL,
        service_zone_id           UUID REFERENCES service_zones (id) ON DELETE RESTRICT, -- NULL = all zones
        version                   INTEGER NOT NULL CHECK (version >= 1),
        currency                  CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
        base_fare                 NUMERIC(10, 2) NOT NULL CHECK (base_fare BETWEEN 0 AND 5000),
        per_km_rate               NUMERIC(10, 2) NOT NULL CHECK (per_km_rate > 0 AND per_km_rate <= 500),
        per_minute_rate           NUMERIC(10, 2) NOT NULL CHECK (per_minute_rate BETWEEN 0 AND 50),
        minimum_fare              NUMERIC(10, 2) NOT NULL CHECK (minimum_fare BETWEEN 0 AND 5000),
        hill_multiplier           NUMERIC(3, 2) NOT NULL DEFAULT 1.00 CHECK (hill_multiplier BETWEEN 1 AND 3),
        waiting_charge_per_minute NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (waiting_charge_per_minute BETWEEN 0 AND 50),
        is_active                 BOOLEAN NOT NULL DEFAULT FALSE,
        replaces_id               UUID REFERENCES pricing_configs (id) ON DELETE RESTRICT,
        activated_at              TIMESTAMPTZ,
        deactivated_at            TIMESTAMPTZ,
        created_by                UUID REFERENCES users (id) ON DELETE SET NULL,
        updated_by                UUID REFERENCES users (id) ON DELETE SET NULL,
        created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX pricing_configs_scope_version_key ON pricing_configs
        (vehicle_type, COALESCE(service_zone_id, '00000000-0000-0000-0000-000000000000'::uuid), version);
      -- At most one active configuration per vehicle type and scope.
      CREATE UNIQUE INDEX pricing_configs_one_active ON pricing_configs
        (vehicle_type, COALESCE(service_zone_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE is_active;
      CREATE INDEX pricing_configs_zone_idx ON pricing_configs (service_zone_id);

      CREATE FUNCTION pricing_configs_immutable_values() RETURNS trigger AS $$
      BEGIN
        IF NEW.vehicle_type IS DISTINCT FROM OLD.vehicle_type
           OR NEW.service_zone_id IS DISTINCT FROM OLD.service_zone_id
           OR NEW.version IS DISTINCT FROM OLD.version
           OR NEW.currency IS DISTINCT FROM OLD.currency
           OR NEW.base_fare IS DISTINCT FROM OLD.base_fare
           OR NEW.per_km_rate IS DISTINCT FROM OLD.per_km_rate
           OR NEW.per_minute_rate IS DISTINCT FROM OLD.per_minute_rate
           OR NEW.minimum_fare IS DISTINCT FROM OLD.minimum_fare
           OR NEW.hill_multiplier IS DISTINCT FROM OLD.hill_multiplier
           OR NEW.waiting_charge_per_minute IS DISTINCT FROM OLD.waiting_charge_per_minute
           OR NEW.replaces_id IS DISTINCT FROM OLD.replaces_id
           OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
          RAISE EXCEPTION 'pricing configuration values are immutable; create a new version'
            USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
      CREATE TRIGGER pricing_configs_immutable_values BEFORE UPDATE ON pricing_configs
        FOR EACH ROW EXECUTE FUNCTION pricing_configs_immutable_values();

      CREATE TYPE pricing_audit_action AS ENUM ('created', 'updated', 'activated', 'deactivated');
      CREATE TABLE pricing_audit_events (
        id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pricing_config_id UUID NOT NULL REFERENCES pricing_configs (id) ON DELETE CASCADE,
        action            pricing_audit_action NOT NULL,
        actor_user_id     UUID REFERENCES users (id) ON DELETE SET NULL,
        changes           JSONB NOT NULL DEFAULT '{}',
        created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX pricing_audit_events_config_idx ON pricing_audit_events (pricing_config_id, created_at);
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP TABLE pricing_audit_events;
      DROP TYPE pricing_audit_action;
      DROP TABLE pricing_configs;
      DROP FUNCTION pricing_configs_immutable_values();
      ALTER TABLE service_zones DROP COLUMN hill_pricing;
    `);
  },
};
