const { Router } = require('express');
const controller = require('./captain.controller');
const schemas = require('./captain.validation');
const { validate } = require('../../middleware/validate.middleware');
const { authenticate, authorizeRoles, requireVerifiedMobile } = require('../../middleware/auth.middleware');

const router = Router();
router.use(authenticate, authorizeRoles('captain'), requireVerifiedMobile);

router.get('/me/availability', controller.getAvailability);
router.post('/me/online', validate({ body: schemas.goOnline }), controller.goOnline);
router.post('/me/offline', controller.goOffline);
router.get('/me/vehicles', controller.listVehicles);
router.post('/me/vehicles', validate({ body: schemas.registerVehicle }), controller.registerVehicle);

module.exports = router;

/**
 * @openapi
 * tags:
 *   - name: Captain
 *     description: Captain availability and vehicles (captain token required).
 *
 * /captains/me/availability:
 *   get:
 *     tags: [Captain]
 *     summary: Current online/offline state
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Availability, content: { application/json: { schema: { $ref: '#/components/schemas/AvailabilityResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /captains/me/online:
 *   post:
 *     tags: [Captain]
 *     summary: Go online at the given location (also refreshes it)
 *     description: >
 *       Approved captains with a valid licence, at least one ride-eligible vehicle, and a location inside an
 *       active service zone. Keep the Socket.IO connection open while online: after
 *       CAPTAIN_PRESENCE_GRACE_SECONDS without a connection (and no active ride) the captain is set offline.
 *     security: [{ bearerAuth: [] }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/Coordinates' } } } }
 *     responses:
 *       200: { description: Online, content: { application/json: { schema: { $ref: '#/components/schemas/AvailabilityResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       409: { $ref: '#/components/responses/RideConflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *
 * /captains/me/offline:
 *   post:
 *     tags: [Captain]
 *     summary: Go offline (an active ride continues; no new requests)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Offline, content: { application/json: { schema: { $ref: '#/components/schemas/AvailabilityResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /captains/me/vehicles:
 *   get:
 *     tags: [Captain]
 *     summary: My vehicles
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Vehicles, content: { application/json: { schema: { $ref: '#/components/schemas/VehicleListResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   post:
 *     tags: [Captain]
 *     summary: Register a vehicle (pending until an admin approves it)
 *     security: [{ bearerAuth: [] }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/RegisterVehicleBody' } } } }
 *     responses:
 *       201: { description: Registered, content: { application/json: { schema: { $ref: '#/components/schemas/VehicleResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
