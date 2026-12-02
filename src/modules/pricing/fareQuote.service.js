const { Op } = require('sequelize');
const env = require('../../config/env');
const { FareQuote, PricingConfig } = require('../../database/models');
const { AppError } = require('../../utils/appError');
const { formatMinor } = require('../../utils/money');
const { getTrustedRoute } = require('../locations/routing');
const { assertTripDistance, findTripZones } = require('../rides/tripChecks');
const { calculateFare, toFareBreakdown } = require('./fareCalculator');
const { resolveActivePricing, ratesOf } = require('./pricing.service');

const COORDINATE_TOLERANCE = 1e-6; // degrees, about 0.1 m
const samePoint = (geo, p) =>
  Math.abs(geo.coordinates[1] - p.latitude) <= COORDINATE_TOLERANCE && Math.abs(geo.coordinates[0] - p.longitude) <= COORDINATE_TOLERANCE;

function toQuoteView(quote) {
  return {
    id: quote.id,
    vehicleType: quote.vehicleType,
    currency: quote.currency,
    distanceMeters: quote.routeDistanceMeters,
    durationSeconds: quote.routeDurationSeconds,
    hillRoute: quote.hillRoute,
    pricingVersion: quote.pricingVersion,
    fare: quote.fareBreakdown,
    totalFare: quote.fareBreakdown.total,
    createdAt: quote.createdAt,
    expiresAt: quote.expiresAt,
  };
}

/**
 * Server-side estimate for the signed-in customer: service-zone check, active pricing,
 * trusted route from the routing provider, fare calculation. Stored as a single-use,
 * expiring quote bound to the customer, both points, the vehicle type and the pricing version.
 */
async function createEstimate(customer, { vehicleType, pickup, destination }) {
  assertTripDistance(pickup, destination);
  const { pickupZone, destinationZone } = await findTripZones(pickup, destination);
  const pricing = await resolveActivePricing(vehicleType, pickupZone.id);
  if (!pricing) throw new AppError(503, `Fares for ${vehicleType} rides are not configured in this area yet`);

  const route = await getTrustedRoute({ origin: pickup, destination, vehicleType });
  // Hill pricing is decided by the server from admin-flagged zones, never by the client.
  const hillRoute = Boolean(pickupZone.hillPricing || destinationZone.hillPricing);
  const inputs = { distanceMeters: route.distanceMeters, durationSeconds: route.durationSeconds, hillRoute, waitingMinutes: 0 };
  const rates = ratesOf(pricing);
  const amounts = calculateFare(rates, inputs);
  const breakdown = toFareBreakdown(rates, inputs, amounts, pricing.currency);

  const now = Date.now();
  const quote = await FareQuote.create({
    customerId: customer.id,
    vehicleType,
    pickupLocation: { type: 'Point', coordinates: [pickup.longitude, pickup.latitude] },
    destinationLocation: { type: 'Point', coordinates: [destination.longitude, destination.latitude] },
    pickupZoneId: pickupZone.id,
    destinationZoneId: destinationZone.id,
    hillRoute,
    routeDistanceMeters: route.distanceMeters,
    routeDurationSeconds: route.durationSeconds,
    routingProvider: route.provider,
    pricingConfigId: pricing.id,
    pricingVersion: pricing.version,
    currency: pricing.currency,
    fareBreakdown: breakdown,
    totalFare: formatMinor(amounts.total),
    createdAt: new Date(now),
    expiresAt: new Date(now + env.FARE_QUOTE_TTL_SECONDS * 1000),
  });
  return toQuoteView(quote);
}

/**
 * Validates and consumes a quote inside the caller's transaction (row-locked, so two
 * bookings cannot use the same quote). Returns the fare snapshot for the ride.
 */
async function consumeQuote({ customer, quoteId, vehicleType, pickup, destination }, transaction) {
  const quote = await FareQuote.findByPk(quoteId, { lock: transaction.LOCK.UPDATE, transaction });
  if (!quote || quote.customerId !== customer.id) throw new AppError(404, 'Fare quote not found');
  if (quote.consumedAt) throw new AppError(409, 'This fare quote has already been used');
  if (quote.expiresAt <= new Date()) throw new AppError(410, 'This fare quote has expired; request a new estimate');

  const mismatches = [
    quote.vehicleType !== vehicleType && { field: 'body.vehicleType', message: 'vehicleType differs from the quote' },
    !samePoint(quote.pickupLocation, pickup) && { field: 'body.pickup', message: 'pickup differs from the quote' },
    !samePoint(quote.destinationLocation, destination) && { field: 'body.destination', message: 'destination differs from the quote' },
  ].filter(Boolean);
  if (mismatches.length) throw new AppError(422, 'The ride does not match the fare quote', mismatches);

  // Shared lock: an admin cannot switch this pricing off halfway through the booking.
  const pricing = await PricingConfig.findByPk(quote.pricingConfigId, { lock: transaction.LOCK.SHARE, transaction });
  if (!pricing?.isActive) throw new AppError(409, 'Pricing has changed since this quote; request a new estimate');

  await quote.update({ consumedAt: new Date() }, { transaction });
  return {
    fareQuoteId: quote.id,
    pricingConfigId: quote.pricingConfigId,
    pricingVersion: quote.pricingVersion,
    currency: quote.currency,
    routeDistanceMeters: quote.routeDistanceMeters,
    routeDurationSeconds: quote.routeDurationSeconds,
    hillRoute: quote.hillRoute,
    fareBreakdown: quote.fareBreakdown,
    estimatedFare: quote.totalFare,
  };
}

/** Deletes unused quotes that expired over an hour ago. Returns the count. */
function purgeExpiredQuotes() {
  return FareQuote.destroy({ where: { consumedAt: null, expiresAt: { [Op.lt]: new Date(Date.now() - 3600000) } } });
}

module.exports = { createEstimate, consumeQuote, purgeExpiredQuotes, toQuoteView };
