// OpenAPI components for pricing and fare quotes.
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const str = (extra = {}) => ({ type: 'string', ...extra });
const nullable = (schema) => ({ ...schema, nullable: true });
const obj = (properties, required) => ({ type: 'object', properties, ...(required && { required }) });
const envelope = (data) => obj({ success: { type: 'boolean', example: true }, message: str(), data }, ['success', 'message']);
const money = (example) => str({ pattern: '^-?\\d+\\.\\d{2}$', example });
const rate = (max, extra = {}) => ({ type: 'number', minimum: 0, maximum: max, multipleOf: 0.01, ...extra });
const latitude = { type: 'number', minimum: -90, maximum: 90 };
const longitude = { type: 'number', minimum: -180, maximum: 180 };
const vehicleType = str({ enum: ['bike', 'scooty', 'car'] });
const rateProps = {
  baseFare: rate(5000, { example: 25 }),
  perKmRate: rate(500, { exclusiveMinimum: true, example: 8 }),
  perMinuteRate: rate(50, { example: 1 }),
  minimumFare: rate(5000, { example: 40 }),
  hillMultiplier: { type: 'number', minimum: 1, maximum: 3, multipleOf: 0.01, default: 1, example: 1.2 },
  waitingChargePerMinute: rate(50, { default: 0 }),
};

module.exports = {
  parameters: { PricingId: { in: 'path', name: 'pricingId', required: true, schema: str({ format: 'uuid' }) } },
  schemas: {
    EstimateFareBody: obj(
      {
        vehicleType,
        pickup: obj({ latitude, longitude, address: str() }, ['latitude', 'longitude']),
        destination: obj({ latitude, longitude, address: str() }, ['latitude', 'longitude']),
      },
      ['vehicleType', 'pickup', 'destination'],
    ),
    FareBreakdown: obj({
      currency: str({ example: 'INR' }),
      baseFare: money('25.00'),
      distanceFare: money('96.00'),
      timeFare: money('20.00'),
      hillAdjustment: money('0.00'),
      waitingCharge: money('0.00'),
      minimumFareAdjustment: money('0.00'),
      roundingAdjustment: money('0.00'),
      total: money('141.00'),
      rates: obj(Object.fromEntries(Object.keys(rateProps).map((k) => [k, money()]))),
      inputs: obj({ distanceMeters: { type: 'integer' }, durationSeconds: { type: 'integer' }, hillRoute: { type: 'boolean' }, waitingMinutes: { type: 'integer' } }),
    }),
    FareQuote: obj({
      id: str({ format: 'uuid', description: 'Send as quoteId to POST /rides' }),
      vehicleType,
      currency: str(),
      distanceMeters: { type: 'integer' },
      durationSeconds: { type: 'integer' },
      hillRoute: { type: 'boolean' },
      pricingVersion: { type: 'integer' },
      fare: ref('FareBreakdown'),
      totalFare: money('141.00'),
      createdAt: str({ format: 'date-time' }),
      expiresAt: str({ format: 'date-time' }),
    }),
    FareQuoteResponse: envelope(obj({ quote: ref('FareQuote') })),
    RideFare: nullable(
      obj({
        currency: str(),
        estimatedFare: money('141.00'),
        finalFare: nullable(money('141.00')),
        finalizedAt: nullable(str({ format: 'date-time' })),
        finalizationBasis: nullable(str({ enum: ['quote'] })),
        pricingVersion: { type: 'integer' },
        distanceMeters: { type: 'integer' },
        durationSeconds: { type: 'integer' },
        hillRoute: { type: 'boolean' },
        breakdown: ref('FareBreakdown'),
      }),
    ),
    CreatePricingBody: obj(
      { vehicleType, serviceZoneId: nullable(str({ format: 'uuid', description: 'Omit or null for all zones' })), currency: str({ enum: ['INR'] }), ...rateProps, activate: { type: 'boolean', default: false } },
      ['vehicleType', 'baseFare', 'perKmRate', 'perMinuteRate', 'minimumFare'],
    ),
    UpdatePricingBody: { ...obj(rateProps), minProperties: 1 },
    Pricing: obj({
      id: str({ format: 'uuid' }),
      vehicleType,
      serviceZoneId: nullable(str({ format: 'uuid' })),
      scope: str({ enum: ['global', 'zone'] }),
      version: { type: 'integer' },
      currency: str(),
      ...Object.fromEntries(Object.keys(rateProps).map((k) => [k, money()])),
      isActive: { type: 'boolean' },
      replacesId: nullable(str({ format: 'uuid' })),
      activatedAt: nullable(str({ format: 'date-time' })),
      deactivatedAt: nullable(str({ format: 'date-time' })),
      createdBy: nullable(str({ format: 'uuid' })),
      updatedBy: nullable(str({ format: 'uuid' })),
      createdAt: str({ format: 'date-time' }),
      updatedAt: str({ format: 'date-time' }),
      audit: {
        type: 'array',
        description: 'Single-configuration view only',
        items: obj({ action: str({ enum: ['created', 'updated', 'activated', 'deactivated'] }), actorUserId: nullable(str()), changes: { type: 'object' }, at: str({ format: 'date-time' }) }),
      },
    }),
    PricingResponse: envelope(obj({ pricing: ref('Pricing') })),
    PricingListResponse: envelope(obj({ pricing: { type: 'array', items: ref('Pricing') } })),
  },
  responses: {
    FareUnavailable: {
      description: 'No routing provider configured, route service failing, or no active pricing for this vehicle type and area',
      content: { 'application/json': { schema: ref('ErrorResponse') } },
    },
    QuoteExpired: { description: 'The fare quote has expired', content: { 'application/json': { schema: ref('ErrorResponse') } } },
  },
};
