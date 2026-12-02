const path = require('node:path');
const Joi = require('joi');

require('dotenv').config({ path: path.resolve(__dirname, '../../.env'), quiet: true });

const port = Joi.number().integer().min(1).max(65535);
const positive = Joi.number().integer().positive();
const secret = Joi.string().min(32).required();

const schema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'test', 'production').default('development'),
  PORT: port.default(5000),
  DB_HOST: Joi.string().required(),
  DB_PORT: port.default(5432),
  DB_NAME: Joi.string().required(),
  DB_NAME_TEST: Joi.string().default('pahadiride_test_db'),
  DB_USER: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_LOGGING: Joi.boolean().default(false),

  JWT_ACCESS_SECRET: secret,
  JWT_REFRESH_SECRET: secret.invalid(Joi.ref('JWT_ACCESS_SECRET')).messages({
    'any.invalid': 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET',
  }),
  JWT_ACCESS_TTL: Joi.string().pattern(/^\d+[smhd]$/).default('15m'),
  JWT_REFRESH_TTL_DAYS: positive.max(365).default(30),

  OTP_HASH_SECRET: secret
    .invalid(Joi.ref('JWT_ACCESS_SECRET'), Joi.ref('JWT_REFRESH_SECRET'))
    .messages({ 'any.invalid': 'OTP_HASH_SECRET must differ from the JWT secrets' }),
  OTP_EXPIRY_SECONDS: Joi.number().integer().min(60).max(1800).default(300),
  OTP_RESEND_COOLDOWN_SECONDS: Joi.number().integer().min(0).max(900).default(60),
  OTP_MAX_ATTEMPTS: Joi.number().integer().min(1).max(10).default(5),
  OTP_MAX_REQUESTS_PER_HOUR: Joi.number().integer().min(1).max(50).default(5),
  OTP_PROVIDER: Joi.string()
    .valid('none', 'development', 'msg91')
    .default('none')
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.invalid('development').messages({
        'any.invalid': 'OTP_PROVIDER=development is not allowed in production',
      }),
    }),
  // MSG91 (OTP_PROVIDER=msg91). Missing key or template keeps delivery disabled (503).
  MSG91_AUTH_KEY: Joi.string().allow('').default(''),
  MSG91_TEMPLATE_ID: Joi.string().allow('').default(''),
  MSG91_SENDER_ID: Joi.string().allow('').pattern(/^[A-Z]{6}$/).default('').messages({
    'string.pattern.base': 'MSG91_SENDER_ID must be a 6-letter uppercase DLT sender ID',
  }),
  MSG91_OTP_VARIABLE: Joi.string().pattern(/^[A-Za-z0-9_]{1,30}$/).default('otp'),
  MSG91_FLOW_URL: Joi.string().uri({ scheme: ['https'] }).default('https://control.msg91.com/api/v5/flow'),
  MSG91_TIMEOUT_MS: Joi.number().integer().min(1000).max(30000).default(10000),
  CUSTOMER_OTP_SIGNUP_ENABLED: Joi.boolean().default(true),
  BCRYPT_SALT_ROUNDS: Joi.number().integer().min(10).max(15).default(12),

  UNVERIFIED_ACCOUNT_TTL_DAYS: Joi.number().integer().min(1).max(365).default(7),
  ACCOUNT_CLEANUP_ENABLED: Joi.boolean().default(true),
  ACCOUNT_CLEANUP_INTERVAL_MINUTES: Joi.number().integer().min(5).max(10080).default(60),
  ACCOUNT_CLEANUP_BATCH_SIZE: Joi.number().integer().min(1).max(5000).default(500),

  CORS_ORIGINS: Joi.string()
    .allow('')
    .default('')
    .custom((value) => value.split(',').map((o) => o.trim()).filter(Boolean)),
  RATE_LIMIT_WINDOW_MS: positive.default(900000),
  RATE_LIMIT_MAX: positive.default(300),
  AUTH_RATE_LIMIT_WINDOW_MS: positive.default(900000),
  AUTH_RATE_LIMIT_MAX_REQUESTS: positive.default(20),
  SWAGGER_ENABLED: Joi.boolean().default(true),
  // Rides. Booking stays OFF unless explicitly enabled: commercial passenger transport needs
  // permits, vehicle requirements and insurance verified first.
  RIDE_BOOKING_ENABLED: Joi.boolean().default(false),
  RIDE_SEARCH_TIMEOUT_MINUTES: Joi.number().integer().min(1).max(120).default(10),
  RIDE_REQUEST_RADIUS_METERS: Joi.number().integer().min(500).max(50000).default(5000),
  RIDE_MIN_DISTANCE_METERS: Joi.number().integer().min(50).max(5000).default(200),
  RIDE_MAX_DISTANCE_METERS: Joi.number().integer().min(1000).max(500000).default(150000),
  RIDE_RATE_LIMIT_MAX_REQUESTS: positive.default(60),
  CAPTAIN_PRESENCE_GRACE_SECONDS: Joi.number().integer().min(30).max(3600).default(120),
  RIDE_MAINTENANCE_INTERVAL_SECONDS: Joi.number().integer().min(10).max(3600).default(60),

  // Routing (server-side route distance/duration for fares). none = estimates return 503.
  ROUTING_PROVIDER: Joi.string().valid('none', 'google').default('none'),
  GOOGLE_MAPS_API_KEY: Joi.string().allow('').default(''),
  GOOGLE_ROUTES_URL: Joi.string().uri({ scheme: ['https'] }).default('https://routes.googleapis.com/directions/v2:computeRoutes'),
  GOOGLE_ROUTES_TWO_WHEELER: Joi.boolean().default(true),
  ROUTING_TIMEOUT_MS: Joi.number().integer().min(1000).max(30000).default(8000),
  ROUTE_MAX_DISTANCE_METERS: Joi.number().integer().min(1000).max(1000000).default(300000),
  FARE_QUOTE_TTL_SECONDS: Joi.number().integer().min(60).max(1800).default(300),

  // Live GPS tracking. Defaults match the location guard's original (Phase 3) values.
  LOCATION_MIN_INTERVAL_MS: Joi.number().integer().min(250).max(60000).default(2000),
  LOCATION_MAX_AGE_SECONDS: Joi.number().integer().min(5).max(300).default(30),
  LOCATION_MAX_FUTURE_SKEW_SECONDS: Joi.number().integer().min(0).max(60).default(5),
  LOCATION_MAX_SPEED_MPS: Joi.number().integer().min(20).max(100).default(70),
  LOCATION_PERSIST_INTERVAL_SECONDS: Joi.number().integer().min(1).max(600).default(15),
  LOCATION_PERSIST_DISTANCE_METERS: Joi.number().integer().min(5).max(5000).default(50),
  TRACKING_EVENTS_PER_MINUTE: Joi.number().integer().min(10).max(1200).default(120),
  // Admins may watch a ride's live location only when this is on, and only with a stated reason (logged).
  ADMIN_LIVE_TRACKING_ENABLED: Joi.boolean().default(false),

  // Connected sockets re-check account and session state at most this often (on incoming events).
  SOCKET_AUTH_RECHECK_SECONDS: Joi.number().integer().min(0).max(300).default(30),
}).unknown(true);

const { value, error } = schema.validate(process.env, { abortEarly: false });

if (error) {
  // Joi's messages for these rules name the variable without echoing its value.
  const problems = error.details.map((d) => `  ${d.message}`);
  throw new Error(`Invalid environment configuration:\n${problems.join('\n')}`);
}

// An empty string skips .custom(), so normalise it here.
if (!Array.isArray(value.CORS_ORIGINS)) value.CORS_ORIGINS = [];

module.exports = Object.freeze(value);
