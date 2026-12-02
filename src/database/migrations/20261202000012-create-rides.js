module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TYPE ride_status AS ENUM
        ('requested', 'searching', 'accepted', 'arriving', 'in_progress', 'completed', 'cancelled');
      CREATE TYPE ride_actor AS ENUM ('customer', 'captain', 'admin', 'system');

      CREATE TABLE rides (
        id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        reference            VARCHAR(12) NOT NULL CHECK (reference ~ '^PR-[A-Z2-9]{8}$'),
        -- RESTRICT: ride records are business records and must not vanish with an account.
        customer_id          UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        captain_id           UUID REFERENCES captain_profiles (id) ON DELETE RESTRICT,
        vehicle_id           UUID REFERENCES vehicles (id) ON DELETE RESTRICT,
        vehicle_type         vehicle_type NOT NULL,
        status               ride_status NOT NULL,
        pickup_location      geography(Point, 4326) NOT NULL,
        pickup_address       VARCHAR(300) NOT NULL,
        destination_location geography(Point, 4326) NOT NULL,
        destination_address  VARCHAR(300) NOT NULL,
        pickup_zone_id       UUID REFERENCES service_zones (id) ON DELETE RESTRICT,
        requested_at         TIMESTAMPTZ NOT NULL,
        accepted_at          TIMESTAMPTZ,
        arriving_at          TIMESTAMPTZ,
        started_at           TIMESTAMPTZ,
        completed_at         TIMESTAMPTZ,
        cancelled_at         TIMESTAMPTZ,
        cancelled_by         ride_actor,
        cancelled_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
        cancellation_reason  VARCHAR(300),
        created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT rides_reference_key UNIQUE (reference),
        CONSTRAINT rides_assignment_check CHECK (
          status IN ('requested', 'searching', 'cancelled')
          OR (captain_id IS NOT NULL AND vehicle_id IS NOT NULL AND accepted_at IS NOT NULL)
        ),
        CONSTRAINT rides_started_check CHECK (status NOT IN ('in_progress', 'completed') OR started_at IS NOT NULL),
        CONSTRAINT rides_completed_check CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
        CONSTRAINT rides_cancelled_check CHECK (
          (status = 'cancelled') = (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL)
        )
      );

      CREATE INDEX rides_customer_idx ON rides (customer_id, requested_at DESC);
      CREATE INDEX rides_captain_idx ON rides (captain_id, requested_at DESC);
      CREATE INDEX rides_status_idx ON rides (status, requested_at);
      CREATE INDEX rides_searching_pickup_idx ON rides USING GIST (pickup_location) WHERE status = 'searching';
      -- At most one active ride per customer and per captain (race-proof backstop).
      CREATE UNIQUE INDEX rides_one_active_per_customer ON rides (customer_id)
        WHERE status IN ('requested', 'searching', 'accepted', 'arriving', 'in_progress');
      CREATE UNIQUE INDEX rides_one_active_per_captain ON rides (captain_id)
        WHERE status IN ('accepted', 'arriving', 'in_progress');

      -- Audit trail: every status change, who made it and why.
      CREATE TABLE ride_status_events (
        id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        ride_id       UUID NOT NULL REFERENCES rides (id) ON DELETE CASCADE,
        from_status   ride_status,
        to_status     ride_status NOT NULL,
        actor_role    ride_actor NOT NULL,
        actor_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
        reason        VARCHAR(300),
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX ride_status_events_ride_idx ON ride_status_events (ride_id, created_at);
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP TABLE ride_status_events;
      DROP TABLE rides;
      DROP TYPE ride_actor;
      DROP TYPE ride_status;
    `);
  },
};
