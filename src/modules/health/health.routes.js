const { Router } = require('express');
const controller = require('./health.controller');

const router = Router();

/**
 * @openapi
 * /health:
 *   get:
 *     tags: [Health]
 *     summary: API liveness check
 *     responses:
 *       200:
 *         description: The API process is running
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SuccessResponse'
 *             example: { success: true, message: PahadiRide API is running }
 */
router.get('/', controller.liveness);

/**
 * @openapi
 * /health/db:
 *   get:
 *     tags: [Health]
 *     summary: PostgreSQL and PostGIS readiness check
 *     responses:
 *       200:
 *         description: Database and PostGIS are available
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SuccessResponse'
 *       503:
 *         description: Database or PostGIS unavailable
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.get('/db', controller.readiness);

module.exports = router;
