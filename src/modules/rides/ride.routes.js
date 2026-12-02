const { Router } = require('express');
const env = require('../../config/env');
const controller = require('./ride.controller');
const schemas = require('./ride.validation');
const { validate } = require('../../middleware/validate.middleware');
const { createRateLimiter } = require('../../middleware/rateLimit.middleware');
const { authenticate, authorizeRoles, requireVerifiedMobile } = require('../../middleware/auth.middleware');

const router = Router();

// Ride actions per signed-in user.
const rideLimiter = createRateLimiter({
  windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
  limit: env.RIDE_RATE_LIMIT_MAX_REQUESTS,
  message: 'Too many ride requests. Please try again later.',
  keyGenerator: (req) => `ride:${req.auth.userId}`,
});
const params = validate({ params: schemas.rideParams });

router.use(authenticate, requireVerifiedMobile);

router.post('/estimate', authorizeRoles('customer'), rideLimiter, validate({ body: schemas.estimateFare }), controller.estimateFare);
router.post('/', authorizeRoles('customer'), controller.requireBookingEnabled, rideLimiter, validate({ body: schemas.createRide }), controller.createRide);
router.get('/', authorizeRoles('customer', 'captain'), validate({ query: schemas.listRides }), controller.listRides);
router.get('/available', authorizeRoles('captain'), controller.listAvailable);
router.get('/:rideId', authorizeRoles('customer', 'captain', 'admin'), params, controller.getRide);
router.post('/:rideId/accept', authorizeRoles('captain'), rideLimiter, params, validate({ body: schemas.acceptRide }), controller.acceptRide);
for (const [action, roles] of [
  ['arrive', ['captain']],
  ['start', ['captain']],
  ['complete', ['captain', 'admin']],
  ['cancel', ['customer', 'captain', 'admin']],
]) {
  router.post(`/:rideId/${action}`, authorizeRoles(...roles), rideLimiter, params, validate({ body: schemas.transition }), controller.transition(action));
}

module.exports = router;

/**
 * @openapi
 * tags:
 *   - name: Rides
 *     description: >
 *       Ride booking and lifecycle. searching → accepted → arriving → in_progress → completed, or cancelled.
 *       Booking is OFF unless RIDE_BOOKING_ENABLED=true (503 otherwise), and needs active service zones.
 *       Rides the caller may not see return 404. Ride actions are rate limited per user.
 *
 * /rides/estimate:
 *   post:
 *     tags: [Rides]
 *     summary: Fare estimate and quote (customer)
 *     description: >
 *       The server checks service zones, gets the route distance and duration from the routing provider,
 *       applies the active pricing (pickup zone's own, else global) and stores a single-use quote that
 *       expires after FARE_QUOTE_TTL_SECONDS. Hill pricing applies when pickup or destination is in a zone
 *       an admin flagged as hill. Works even when booking is disabled. Fare, distance or duration fields
 *       in the request are rejected.
 *     security: [{ bearerAuth: [] }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/EstimateFareBody' } } } }
 *     responses:
 *       201: { description: Quote, content: { application/json: { schema: { $ref: '#/components/schemas/FareQuoteResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *       503: { $ref: '#/components/responses/FareUnavailable' }
 *
 * /rides:
 *   post:
 *     tags: [Rides]
 *     summary: Request a ride with a fare quote (customer)
 *     description: >
 *       Needs a valid quoteId from POST /rides/estimate for the same customer, vehicle type, pickup and
 *       destination. The quote is consumed and its fare stored on the ride (immutable). Expired (410),
 *       used (409), mismatched (422), another customer's (404) or repriced (409) quotes are refused.
 *       Pickup and destination must still be inside active service zones. One active ride per customer.
 *       The ride starts in "searching"; ids, status, timestamps and fare are set by the server.
 *     security: [{ bearerAuth: [] }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/CreateRideBody' } } } }
 *     responses:
 *       201: { description: Ride requested, content: { application/json: { schema: { $ref: '#/components/schemas/RideResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/RideConflict' }
 *       410: { $ref: '#/components/responses/QuoteExpired' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *       503: { $ref: '#/components/responses/BookingDisabled' }
 *   get:
 *     tags: [Rides]
 *     summary: My rides (customer) or my assigned rides (captain), newest first
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { $ref: '#/components/schemas/RideStatus' } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 20 } }
 *       - { in: query, name: offset, schema: { type: integer, minimum: 0, default: 0 } }
 *     responses:
 *       200: { description: Rides, content: { application/json: { schema: { $ref: '#/components/schemas/RideListResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /rides/available:
 *   get:
 *     tags: [Rides]
 *     summary: Ride requests a captain can accept
 *     description: >
 *       Approved, online captains only. Searching rides for the captain's eligible vehicle types with pickup
 *       within RIDE_REQUEST_RADIUS_METERS of the location sent when going online. No customer details.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Ride requests, content: { application/json: { schema: { $ref: '#/components/schemas/AvailableRidesResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       409: { $ref: '#/components/responses/RideConflict' }
 *
 * /rides/{rideId}:
 *   get:
 *     tags: [Rides]
 *     summary: Ride details (its customer, its assigned captain, or an admin)
 *     description: Admins also get ids and the full status history.
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/RideId' }]
 *     responses:
 *       200: { description: Ride, content: { application/json: { schema: { $ref: '#/components/schemas/RideResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /rides/{rideId}/accept:
 *   post:
 *     tags: [Rides]
 *     summary: Accept a ride (approved, online captain)
 *     description: >
 *       Exactly one captain can accept a ride; others get 409. A captain can have one active ride.
 *       Uses one of the captain's eligible vehicles of the ride's type (send vehicleId if there are several).
 *       The pickup must be within RIDE_REQUEST_RADIUS_METERS. The customer is notified (ride:accepted).
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/RideId' }]
 *     requestBody: { content: { application/json: { schema: { $ref: '#/components/schemas/AcceptRideBody' } } } }
 *     responses:
 *       200: { description: Accepted, content: { application/json: { schema: { $ref: '#/components/schemas/RideResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/RideConflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *
 * /rides/{rideId}/arrive:
 *   post:
 *     tags: [Rides]
 *     summary: Assigned captain is arriving at pickup (accepted → arriving)
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/RideId' }]
 *     responses:
 *       200: { description: Updated, content: { application/json: { schema: { $ref: '#/components/schemas/RideResponse' } } } }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/RideConflict' }
 *
 * /rides/{rideId}/start:
 *   post:
 *     tags: [Rides]
 *     summary: Assigned captain starts the trip (arriving → in_progress)
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/RideId' }]
 *     responses:
 *       200: { description: Updated, content: { application/json: { schema: { $ref: '#/components/schemas/RideResponse' } } } }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/RideConflict' }
 *
 * /rides/{rideId}/complete:
 *   post:
 *     tags: [Rides]
 *     summary: Complete the trip (in_progress → completed); assigned captain, or admin with a reason
 *     description: The final fare is set once, to the booked quote's fare; fare fields in the body are rejected.
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/RideId' }]
 *     requestBody: { content: { application/json: { schema: { $ref: '#/components/schemas/RideReasonBody' } } } }
 *     responses:
 *       200: { description: Completed, content: { application/json: { schema: { $ref: '#/components/schemas/RideResponse' } } } }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/RideConflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *
 * /rides/{rideId}/cancel:
 *   post:
 *     tags: [Rides]
 *     summary: Cancel a ride
 *     description: >
 *       Customer: their own ride while searching, accepted or arriving (reason optional).
 *       Assigned captain: while accepted or arriving (reason required).
 *       Admin: any active ride (reason required). Completed and cancelled rides cannot change.
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/RideId' }]
 *     requestBody: { content: { application/json: { schema: { $ref: '#/components/schemas/RideReasonBody' } } } }
 *     responses:
 *       200: { description: Cancelled, content: { application/json: { schema: { $ref: '#/components/schemas/RideResponse' } } } }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/RideConflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
