// OpenAPI components for rides, captain availability/vehicles, service zones and admin views.
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const str = (extra = {}) => ({ type: 'string', ...extra });
const nullable = (schema) => ({ ...schema, nullable: true });
const dateTime = str({ format: 'date-time' });
const date = str({ format: 'date' });
const uuid = str({ format: 'uuid' });
const obj = (properties, required) => ({ type: 'object', properties, ...(required && { required }) });
const envelope = (data) => obj({ success: { type: 'boolean', example: true }, message: str(), data }, ['success', 'message']);
const errorResponse = (description) => ({ description, content: { 'application/json': { schema: ref('ErrorResponse') } } });
const latitude = { type: 'number', minimum: -90, maximum: 90, example: 31.1048 };
const longitude = { type: 'number', minimum: -180, maximum: 180, example: 77.1734 };
const vehicleType = str({ enum: ['bike', 'scooty', 'car'] });
const reviewStatus = str({ enum: ['pending', 'under_review', 'verified', 'rejected', 'suspended'] });
const uuidParam = (name, description) => ({ in: 'path', name, required: true, description, schema: uuid });

module.exports = {
  parameters: {
    RideId: uuidParam('rideId', 'Ride id'),
    CaptainId: uuidParam('captainId', 'Captain profile id'),
    VehicleId: uuidParam('vehicleId', 'Vehicle id'),
  },
  schemas: {
    RideStatus: str({ enum: ['requested', 'searching', 'accepted', 'arriving', 'in_progress', 'completed', 'cancelled'] }),
    Coordinates: obj({ latitude, longitude }, ['latitude', 'longitude']),
    Place: obj({ latitude, longitude, address: str({ minLength: 3, maxLength: 300, example: 'The Mall, Shimla' }) }, ['latitude', 'longitude', 'address']),
    CreateRideBody: obj(
      { vehicleType, pickup: ref('Place'), destination: ref('Place'), quoteId: { ...uuid, description: 'From POST /rides/estimate' } },
      ['vehicleType', 'pickup', 'destination', 'quoteId'],
    ),
    AcceptRideBody: obj({ vehicleId: { ...uuid, description: 'Required only when you have several eligible vehicles of this type' } }),
    RideReasonBody: obj({ reason: str({ minLength: 3, maxLength: 300, description: 'Required for admins and for captain cancellations' }) }),
    ReasonBody: obj({ reason: str({ minLength: 3, maxLength: 300 }) }, ['reason']),
    Ride: obj({
      id: uuid,
      reference: str({ example: 'PR-7KQ2M9XA' }),
      status: ref('RideStatus'),
      vehicleType,
      pickup: ref('Place'),
      destination: ref('Place'),
      requestedAt: dateTime,
      acceptedAt: nullable(dateTime),
      arrivingAt: nullable(dateTime),
      startedAt: nullable(dateTime),
      completedAt: nullable(dateTime),
      cancelledAt: nullable(dateTime),
      cancellation: nullable(obj({ by: str({ enum: ['customer', 'captain', 'admin', 'system'] }), reason: nullable(str()) })),
      captain: {
        ...obj({
          fullName: str(),
          vehicle: nullable(obj({ type: vehicleType, make: str(), model: str(), color: nullable(str()), registrationNumber: str() })),
        }),
        description: 'Customer and admin views, once assigned',
      },
      customer: { ...obj({ fullName: str() }), description: 'Captain and admin views' },
      fare: { ...ref('RideFare'), description: 'Booked fare snapshot (null for rides booked before pricing existed)' },
      statusHistory: {
        type: 'array',
        description: 'Admin view only',
        items: obj({ from: nullable(str()), to: str(), actorRole: str(), actorUserId: nullable(uuid), reason: nullable(str()), at: dateTime }),
      },
    }),
    AvailableRide: obj({
      id: uuid,
      reference: str(),
      vehicleType,
      pickup: ref('Place'),
      destination: ref('Place'),
      distanceToPickupMeters: { type: 'integer' },
      tripDistanceMeters: { type: 'integer' },
      estimatedFare: nullable(str({ example: '141.00' })),
      currency: nullable(str()),
      requestedAt: dateTime,
    }),
    RideResponse: envelope(obj({ ride: ref('Ride') })),
    RideListResponse: envelope(obj({ rides: { type: 'array', items: ref('Ride') } })),
    AvailableRidesResponse: envelope(obj({ rides: { type: 'array', items: ref('AvailableRide') } })),

    Availability: obj({ isOnline: { type: 'boolean' }, lastSeenAt: nullable(dateTime), locationUpdatedAt: nullable(dateTime) }),
    AvailabilityResponse: envelope(obj({ availability: ref('Availability') })),
    RegisterVehicleBody: obj(
      {
        type: vehicleType,
        registrationNumber: str({ example: 'HP01AB1234' }),
        make: str({ example: 'Hero' }),
        model: str({ example: 'Splendor' }),
        color: str(),
        manufactureYear: { type: 'integer', minimum: 1990 },
      },
      ['type', 'registrationNumber', 'make', 'model'],
    ),
    Vehicle: obj({
      id: uuid,
      type: vehicleType,
      registrationNumber: str(),
      make: str(),
      model: str(),
      color: nullable(str()),
      manufactureYear: nullable({ type: 'integer' }),
      verificationStatus: reviewStatus,
      rejectionReason: nullable(str()),
      insuranceExpiry: nullable(date),
      permitNumber: nullable(str()),
      permitExpiry: nullable(date),
      isCommercialApproved: { type: 'boolean' },
      isActive: { type: 'boolean' },
      eligibleForRides: { type: 'boolean', description: 'Verified, commercially approved, insurance and permit valid today' },
      reviewedAt: nullable(dateTime),
      createdAt: dateTime,
      captainId: { ...uuid, description: 'Admin view only' },
    }),
    VehicleResponse: envelope(obj({ vehicle: ref('Vehicle') })),
    VehicleListResponse: envelope(obj({ vehicles: { type: 'array', items: ref('Vehicle') } })),
    ApproveVehicleBody: obj(
      {
        insuranceExpiry: date,
        commercialApproved: { type: 'boolean', default: false },
        permitNumber: str({ description: 'Required when commercialApproved' }),
        permitExpiry: { ...date, description: 'Required when commercialApproved' },
      },
      ['insuranceExpiry'],
    ),

    AdminCaptain: obj({
      id: uuid,
      verificationStatus: reviewStatus,
      licenceNumber: nullable(str()),
      licenceExpiry: nullable(date),
      isOnline: { type: 'boolean' },
      verifiedAt: nullable(dateTime),
      reviewedAt: nullable(dateTime),
      reviewedBy: nullable(uuid),
      rejectionReason: nullable(str({ description: 'Rejection or suspension reason' })),
      lastSeenAt: nullable(dateTime),
      createdAt: dateTime,
      user: obj({ id: uuid, fullName: str(), mobile: str(), mobileVerified: { type: 'boolean' }, isActive: { type: 'boolean' }, createdAt: dateTime }),
      vehicles: { type: 'array', items: ref('Vehicle'), description: 'Detail view only' },
    }),
    AdminCaptainResponse: envelope(obj({ captain: ref('AdminCaptain') })),
    AdminCaptainListResponse: envelope(obj({ captains: { type: 'array', items: ref('AdminCaptain') } })),

    GeoJsonPolygon: obj(
      { type: str({ enum: ['Polygon', 'MultiPolygon'] }), coordinates: { type: 'array', items: {}, description: '[longitude, latitude] positions; rings closed' } },
      ['type', 'coordinates'],
    ),
    CreateZoneBody: obj(
      {
        name: str({ example: 'Shimla core' }),
        boundary: ref('GeoJsonPolygon'),
        isActive: { type: 'boolean', default: false },
        hillPricing: { type: 'boolean', default: false, description: 'Routes starting or ending here use the hill multiplier' },
      },
      ['name', 'boundary'],
    ),
    ServiceZone: obj({ id: uuid, name: str(), isActive: { type: 'boolean' }, hillPricing: { type: 'boolean' }, boundary: ref('GeoJsonPolygon'), createdAt: dateTime, updatedAt: dateTime }),
    ServiceZoneResponse: envelope(obj({ zone: ref('ServiceZone') })),
    ServiceZoneListResponse: envelope(obj({ zones: { type: 'array', items: ref('ServiceZone') } })),
  },
  responses: {
    RideConflict: errorResponse('Not possible in the current state (ride taken or not in a valid status, active ride exists, offline, no eligible vehicle)'),
    BookingDisabled: errorResponse('Ride booking is switched off (RIDE_BOOKING_ENABLED=false)'),
  },
};
