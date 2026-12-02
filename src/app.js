const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const swaggerUi = require('swagger-ui-express');

const env = require('./config/env');
const swaggerSpec = require('./config/swagger');
const healthRoutes = require('./modules/health/health.routes');
const authRoutes = require('./modules/auth/auth.routes');
const rideRoutes = require('./modules/rides/ride.routes');
const captainRoutes = require('./modules/captains/captain.routes');
const adminRoutes = require('./modules/admin/admin.routes');
const pricingRoutes = require('./modules/pricing/pricing.routes');
const { notFound, errorHandler } = require('./middleware/error.middleware');
const { createRateLimiter } = require('./middleware/rateLimit.middleware');

const app = express();

app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin: env.CORS_ORIGINS }));
app.use('/api', createRateLimiter({ windowMs: env.RATE_LIMIT_WINDOW_MS, limit: env.RATE_LIMIT_MAX }));
app.use(express.json({ limit: '100kb' }));

if (env.SWAGGER_ENABLED) {
  app.get('/api-docs.json', (req, res) => res.json(swaggerSpec));
  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
}

app.use('/api/v1/health', healthRoutes);
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/rides', rideRoutes);
app.use('/api/v1/captains', captainRoutes);
app.use('/api/v1/admin/pricing', pricingRoutes);
app.use('/api/v1/admin', adminRoutes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
