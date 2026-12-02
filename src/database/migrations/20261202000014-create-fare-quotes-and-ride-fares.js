// Server-generated, single-use fare quotes, and the fare snapshot each ride keeps.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE fare_quotes (
        id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_id            UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        vehicle_type           vehicle_type NOT NULL,
        pickup_location        geography(Point, 4326) NOT NULL,
        destination_location   geography(Point, 4326) NOT NULL,
        pickup_zone_id         UUID REFERENCES service_zones (id) ON DELETE SET NULL,
        destination_zone_id    UUID REFERENCES service_zones (id) ON DELETE SET NULL,
        hill_route             BOOLEAN NOT NULL,
        route_distance_meters  INTEGER NOT NULL CHECK (route_distance_meters > 0),
        route_duration_seconds INTEGER NOT NULL CHECK (route_duration_seconds > 0),
        routing_provider       VARCHAR(30) NOT NULL,
        pricing_config_id      UUID NOT NULL REFERENCES pricing_configs (id) ON DELETE RESTRICT,
        pricing_version        INTEGER NOT NULL,
        currency               CHAR(3) NOT NULL,
        fare_breakdown         JSONB NOT NULL,
        total_fare             NUMERIC(10, 2) NOT NULL CHECK (total_fare >= 0),
        expires_at             TIMESTAMPTZ NOT NULL,
        consumed_at            TIMESTAMPTZ,
        created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT fare_quotes_expiry_check CHECK (expires_at > created_at)
      );
      CREATE INDEX fare_quotes_customer_idx ON fare_quotes (customer_id, created_at DESC);
      CREATE INDEX fare_quotes_unconsumed_expiry_idx ON fare_quotes (expires_at) WHERE consumed_at IS NULL;

      ALTER TABLE rides
        ADD COLUMN fare_quote_id           UUID REFERENCES fare_quotes (id) ON DELETE RESTRICT,
        ADD COLUMN pricing_config_id       UUID REFERENCES pricing_configs (id) ON DELETE RESTRICT,
        ADD COLUMN pricing_version         INTEGER,
        ADD COLUMN currency                CHAR(3),
        ADD COLUMN route_distance_meters   INTEGER CHECK (route_distance_meters > 0),
        ADD COLUMN route_duration_seconds  INTEGER CHECK (route_duration_seconds > 0),
        ADD COLUMN hill_route              BOOLEAN,
        ADD COLUMN fare_breakdown          JSONB,
        ADD COLUMN estimated_fare          NUMERIC(10, 2) CHECK (estimated_fare >= 0),
        ADD COLUMN final_fare              NUMERIC(10, 2) CHECK (final_fare >= 0),
        ADD COLUMN fare_finalized_at       TIMESTAMPTZ,
        ADD COLUMN fare_finalization_basis VARCHAR(20) CHECK (fare_finalization_basis IN ('quote')),
        ADD CONSTRAINT rides_fare_quote_key UNIQUE (fare_quote_id),
        -- The snapshot is all-or-nothing.
        ADD CONSTRAINT rides_fare_snapshot_check CHECK (
          (estimated_fare IS NULL) = (fare_quote_id IS NULL)
          AND (estimated_fare IS NULL) = (fare_breakdown IS NULL)
          AND (estimated_fare IS NULL) = (pricing_config_id IS NULL)
          AND (estimated_fare IS NULL) = (currency IS NULL)
        ),
        ADD CONSTRAINT rides_final_fare_state_check CHECK (
          (final_fare IS NULL) = (fare_finalized_at IS NULL) AND (final_fare IS NULL) = (fare_finalization_basis IS NULL)
        ),
        ADD CONSTRAINT rides_completed_fare_check CHECK (status <> 'completed' OR estimated_fare IS NULL OR final_fare IS NOT NULL);

      -- A booked fare never changes, and a final fare is set once.
      CREATE FUNCTION rides_protect_fare() RETURNS trigger AS $$
      BEGIN
        IF OLD.estimated_fare IS NOT NULL AND (
             NEW.fare_quote_id IS DISTINCT FROM OLD.fare_quote_id
          OR NEW.pricing_config_id IS DISTINCT FROM OLD.pricing_config_id
          OR NEW.pricing_version IS DISTINCT FROM OLD.pricing_version
          OR NEW.currency IS DISTINCT FROM OLD.currency
          OR NEW.route_distance_meters IS DISTINCT FROM OLD.route_distance_meters
          OR NEW.route_duration_seconds IS DISTINCT FROM OLD.route_duration_seconds
          OR NEW.hill_route IS DISTINCT FROM OLD.hill_route
          OR NEW.fare_breakdown IS DISTINCT FROM OLD.fare_breakdown
          OR NEW.estimated_fare IS DISTINCT FROM OLD.estimated_fare) THEN
          RAISE EXCEPTION 'a ride''s booked fare cannot be changed' USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.final_fare IS NOT NULL AND (
             NEW.final_fare IS DISTINCT FROM OLD.final_fare
          OR NEW.fare_finalized_at IS DISTINCT FROM OLD.fare_finalized_at
          OR NEW.fare_finalization_basis IS DISTINCT FROM OLD.fare_finalization_basis) THEN
          RAISE EXCEPTION 'a ride''s final fare cannot be changed' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
      CREATE TRIGGER rides_protect_fare BEFORE UPDATE ON rides FOR EACH ROW EXECUTE FUNCTION rides_protect_fare();
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP TRIGGER rides_protect_fare ON rides;
      DROP FUNCTION rides_protect_fare();
      ALTER TABLE rides
        DROP CONSTRAINT rides_completed_fare_check,
        DROP CONSTRAINT rides_final_fare_state_check,
        DROP CONSTRAINT rides_fare_snapshot_check,
        DROP CONSTRAINT rides_fare_quote_key,
        DROP COLUMN fare_finalization_basis,
        DROP COLUMN fare_finalized_at,
        DROP COLUMN final_fare,
        DROP COLUMN estimated_fare,
        DROP COLUMN fare_breakdown,
        DROP COLUMN hill_route,
        DROP COLUMN route_duration_seconds,
        DROP COLUMN route_distance_meters,
        DROP COLUMN currency,
        DROP COLUMN pricing_version,
        DROP COLUMN pricing_config_id,
        DROP COLUMN fare_quote_id;
      DROP TABLE fare_quotes;
    `);
  },
};
