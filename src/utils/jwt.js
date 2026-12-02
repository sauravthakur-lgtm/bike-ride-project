const jwt = require('jsonwebtoken');
const env = require('../config/env');

const ALGORITHM = 'HS256';
const ISSUER = 'pahadiride';

/** Access token claims: sub = user id, role, sid = session (refresh-token family) id. */
function signAccessToken({ userId, role, sessionId }) {
  return jwt.sign({ role, sid: sessionId }, env.JWT_ACCESS_SECRET, {
    algorithm: ALGORITHM,
    issuer: ISSUER,
    subject: userId,
    expiresIn: env.JWT_ACCESS_TTL,
  });
}

function verifyAccessToken(token) {
  return jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: [ALGORITHM], issuer: ISSUER });
}

module.exports = { signAccessToken, verifyAccessToken, ALGORITHM, ISSUER };
