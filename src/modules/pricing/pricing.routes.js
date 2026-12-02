const { Router } = require('express');
const controller = require('./pricing.controller');
const schemas = require('./pricing.validation');
const { validate } = require('../../middleware/validate.middleware');
const { authenticate, authorizeRoles } = require('../../middleware/auth.middleware');

const router = Router();
router.use(authenticate, authorizeRoles('admin'));
const params = validate({ params: schemas.pricingParams });

router.get('/', validate({ query: schemas.listPricing }), controller.list);
router.post('/', validate({ body: schemas.createPricing }), controller.create);
router.get('/:pricingId', params, controller.get);
router.patch('/:pricingId', params, validate({ body: schemas.updatePricing }), controller.update);
router.post('/:pricingId/activate', params, controller.activate);
router.post('/:pricingId/deactivate', params, controller.deactivate);

module.exports = router;

/**
 * @openapi
 * tags:
 *   - name: Pricing
 *     description: >
 *       Admin-only fare pricing per vehicle type, either global or for one service zone (a zone's own active
 *       configuration wins over the global one). Values are immutable: PATCH creates the next version. At most
 *       one active configuration per vehicle type and area. Every change is audited (who, when, what).
 *
 * /admin/pricing:
 *   get:
 *     tags: [Pricing]
 *     summary: List pricing configurations
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: vehicleType, schema: { type: string, enum: [bike, scooty, car] } }
 *       - { in: query, name: serviceZoneId, schema: { type: string, description: "zone id, or 'global'" } }
 *       - { in: query, name: active, schema: { type: boolean } }
 *     responses:
 *       200: { description: Configurations, content: { application/json: { schema: { $ref: '#/components/schemas/PricingListResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   post:
 *     tags: [Pricing]
 *     summary: Create a pricing configuration (inactive unless activate is true)
 *     security: [{ bearerAuth: [] }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/CreatePricingBody' } } } }
 *     responses:
 *       201: { description: Created, content: { application/json: { schema: { $ref: '#/components/schemas/PricingResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *
 * /admin/pricing/{pricingId}:
 *   get:
 *     tags: [Pricing]
 *     summary: One configuration with its audit trail
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/PricingId' }]
 *     responses:
 *       200: { description: Configuration, content: { application/json: { schema: { $ref: '#/components/schemas/PricingResponse' } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   patch:
 *     tags: [Pricing]
 *     summary: Change rates (creates the next version)
 *     description: >
 *       The new version copies the source with your changes. If the source is active, the new version
 *       replaces it immediately (quotes made with the old version can no longer be booked); otherwise it is an
 *       inactive draft. Historical rides are never affected.
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/PricingId' }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/UpdatePricingBody' } } } }
 *     responses:
 *       201: { description: New version, content: { application/json: { schema: { $ref: '#/components/schemas/PricingResponse' } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *
 * /admin/pricing/{pricingId}/activate:
 *   post:
 *     tags: [Pricing]
 *     summary: Activate (the currently active one for the same vehicle type and area is deactivated)
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/PricingId' }]
 *     responses:
 *       200: { description: Activated, content: { application/json: { schema: { $ref: '#/components/schemas/PricingResponse' } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *
 * /admin/pricing/{pricingId}/deactivate:
 *   post:
 *     tags: [Pricing]
 *     summary: Deactivate (no fares for that vehicle type and area until another is active)
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/PricingId' }]
 *     responses:
 *       200: { description: Deactivated, content: { application/json: { schema: { $ref: '#/components/schemas/PricingResponse' } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
