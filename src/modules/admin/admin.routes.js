const { Router } = require('express');
const controller = require('./admin.controller');
const schemas = require('./admin.validation');
const { validate } = require('../../middleware/validate.middleware');
const { authenticate, authorizeRoles } = require('../../middleware/auth.middleware');

const router = Router();
// Every admin route: valid admin session, re-checked against the database.
router.use(authenticate, authorizeRoles('admin'));

const captain = validate({ params: schemas.captainParams });
const vehicle = validate({ params: schemas.vehicleParams });
const withReason = validate({ body: schemas.reasonBody });

router.get('/captains', validate({ query: schemas.reviewList }), controller.listCaptains);
router.get('/captains/:captainId', captain, controller.getCaptain);
router.post('/captains/:captainId/approve', captain, controller.approveCaptain);
router.post('/captains/:captainId/reject', captain, withReason, controller.rejectCaptain);
router.post('/captains/:captainId/suspend', captain, withReason, controller.suspendCaptain);

router.get('/vehicles', validate({ query: schemas.reviewList }), controller.listVehicles);
router.post('/vehicles/:vehicleId/approve', vehicle, validate({ body: schemas.approveVehicle }), controller.approveVehicle);
router.post('/vehicles/:vehicleId/reject', vehicle, withReason, controller.rejectVehicle);

router.get('/service-zones', controller.listZones);
router.post('/service-zones', validate({ body: schemas.createZone }), controller.createZone);
router.patch('/service-zones/:zoneId', validate({ params: schemas.zoneParams, body: schemas.updateZone }), controller.updateZone);

router.get('/rides', validate({ query: schemas.listRides }), controller.listRides);

module.exports = router;

/**
 * @openapi
 * tags:
 *   - name: Admin
 *     description: >
 *       Admin token required for every endpoint (403 for other roles). Admin accounts are created only with
 *       `npm run admin -- create` on the server; there is no public admin registration.
 *
 * /admin/captains:
 *   get:
 *     tags: [Admin]
 *     summary: Captain applications (default status "pending")
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [pending, under_review, verified, rejected, suspended, all], default: pending } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *       - { in: query, name: offset, schema: { type: integer, default: 0 } }
 *     responses:
 *       200: { description: Captains, content: { application/json: { schema: { $ref: '#/components/schemas/AdminCaptainListResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /admin/captains/{captainId}:
 *   get:
 *     tags: [Admin]
 *     summary: Captain application with vehicles
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CaptainId' }]
 *     responses:
 *       200: { description: Captain, content: { application/json: { schema: { $ref: '#/components/schemas/AdminCaptainResponse' } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /admin/captains/{captainId}/approve:
 *   post:
 *     tags: [Admin]
 *     summary: Approve (or reinstate) a captain
 *     description: Needs a verified mobile number, an active account and an unexpired driving licence. Records reviewer and time.
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CaptainId' }]
 *     responses:
 *       200: { description: Approved, content: { application/json: { schema: { $ref: '#/components/schemas/AdminCaptainResponse' } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *
 * /admin/captains/{captainId}/reject:
 *   post:
 *     tags: [Admin]
 *     summary: Reject a pending or under-review captain (reason required)
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CaptainId' }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/ReasonBody' } } } }
 *     responses:
 *       200: { description: Rejected, content: { application/json: { schema: { $ref: '#/components/schemas/AdminCaptainResponse' } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *
 * /admin/captains/{captainId}/suspend:
 *   post:
 *     tags: [Admin]
 *     summary: Suspend an approved captain (reason required)
 *     description: The captain goes offline and every session (including sockets) is signed out immediately.
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CaptainId' }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/ReasonBody' } } } }
 *     responses:
 *       200: { description: Suspended, content: { application/json: { schema: { $ref: '#/components/schemas/AdminCaptainResponse' } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *
 * /admin/vehicles:
 *   get:
 *     tags: [Admin]
 *     summary: Vehicles awaiting review (default status "pending")
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [pending, under_review, verified, rejected, suspended, all], default: pending } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *       - { in: query, name: offset, schema: { type: integer, default: 0 } }
 *     responses:
 *       200: { description: Vehicles, content: { application/json: { schema: { $ref: '#/components/schemas/VehicleListResponse' } } } }
 *
 * /admin/vehicles/{vehicleId}/approve:
 *   post:
 *     tags: [Admin]
 *     summary: Approve a vehicle after checking its documents
 *     description: >
 *       A vehicle can carry passengers only when commercialApproved is true, with a permit and insurance that
 *       have not expired. Set commercialApproved only after verifying the commercial permit and insurance.
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/VehicleId' }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/ApproveVehicleBody' } } } }
 *     responses:
 *       200: { description: Approved, content: { application/json: { schema: { $ref: '#/components/schemas/VehicleResponse' } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *
 * /admin/vehicles/{vehicleId}/reject:
 *   post:
 *     tags: [Admin]
 *     summary: Reject a vehicle (reason required)
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/VehicleId' }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/ReasonBody' } } } }
 *     responses:
 *       200: { description: Rejected, content: { application/json: { schema: { $ref: '#/components/schemas/VehicleResponse' } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /admin/service-zones:
 *   get:
 *     tags: [Admin]
 *     summary: Service zones
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Zones, content: { application/json: { schema: { $ref: '#/components/schemas/ServiceZoneListResponse' } } } }
 *   post:
 *     tags: [Admin]
 *     summary: Create a service zone (inactive unless isActive is true)
 *     description: GeoJSON Polygon or MultiPolygon in [longitude, latitude] order; must be valid and inside Himachal Pradesh.
 *     security: [{ bearerAuth: [] }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/CreateZoneBody' } } } }
 *     responses:
 *       201: { description: Created, content: { application/json: { schema: { $ref: '#/components/schemas/ServiceZoneResponse' } } } }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *
 * /admin/service-zones/{zoneId}:
 *   patch:
 *     tags: [Admin]
 *     summary: Enable or disable a service zone, or set its hill pricing flag
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: zoneId, required: true, schema: { type: string, format: uuid } }]
 *     requestBody: { required: true, content: { application/json: { schema: { type: object, minProperties: 1, properties: { isActive: { type: boolean }, hillPricing: { type: boolean } } } } } }
 *     responses:
 *       200: { description: Updated, content: { application/json: { schema: { $ref: '#/components/schemas/ServiceZoneResponse' } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /admin/rides:
 *   get:
 *     tags: [Admin]
 *     summary: All rides, newest first (details and history via GET /rides/{rideId})
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { $ref: '#/components/schemas/RideStatus' } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *       - { in: query, name: offset, schema: { type: integer, default: 0 } }
 *     responses:
 *       200: { description: Rides, content: { application/json: { schema: { $ref: '#/components/schemas/RideListResponse' } } } }
 */
