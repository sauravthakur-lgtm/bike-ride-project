const path = require('node:path');
const swaggerJsdoc = require('swagger-jsdoc');
const authComponents = require('../modules/auth/auth.openapi');
const rideComponents = require('../modules/rides/rides.openapi');
const pricingComponents = require('../modules/pricing/pricing.openapi');

const message = { type: 'string' };

module.exports = swaggerJsdoc({
  definition: {
    openapi: '3.0.3',
    info: { title: 'PahadiRide API', version: '1.0.0' },
    servers: [{ url: '/api/v1' }],
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: {
        SuccessResponse: {
          type: 'object',
          required: ['success', 'message'],
          properties: { success: { type: 'boolean', example: true }, message, data: { type: 'object' } },
        },
        ErrorResponse: {
          type: 'object',
          required: ['success', 'message'],
          properties: {
            success: { type: 'boolean', example: false },
            message,
            errors: { type: 'array', items: { type: 'object', properties: { field: message, message } } },
          },
        },
        ...authComponents.schemas,
        ...rideComponents.schemas,
        ...pricingComponents.schemas,
      },
      responses: { ...authComponents.responses, ...rideComponents.responses, ...pricingComponents.responses },
      parameters: { ...rideComponents.parameters, ...pricingComponents.parameters },
    },
  },
  // Glob patterns need forward slashes.
  apis: [path.join(__dirname, '../modules/**/*.routes.js').replace(/\\/g, '/')],
});
