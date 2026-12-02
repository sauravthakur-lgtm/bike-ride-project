const { rateLimit } = require('express-rate-limit');
const { failure } = require('../utils/response');

/**
 * In-memory limiter with the API's error format. Counters are per process;
 * use a shared store (e.g. Redis) before running more than one instance.
 */
function createRateLimiter({ windowMs, limit, message = 'Too many requests', keyGenerator }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    ...(keyGenerator && { keyGenerator }),
    handler: (req, res) => failure(res, { status: 429, message }),
  });
}

module.exports = { createRateLimiter };
