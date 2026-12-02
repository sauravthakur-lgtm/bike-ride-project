const { User } = require('../database/models');
const { AppError } = require('../utils/appError');
const { verifyAccessToken } = require('../utils/jwt');
const { isSessionActive } = require('../modules/auth/token.service');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVALID_TOKEN = 'Invalid or expired token';

/**
 * Verifies an access token, then reloads the account from the database: it must
 * exist, be active, still hold the token's role, and the token's session must not
 * be revoked. Shared by HTTP (authenticate) and Socket.IO.
 * Returns { user (captainProfile loaded for captains), auth: { userId, role, sessionId, expiresAt } }.
 */
async function authenticateAccessToken(token) {
  if (!token || typeof token !== 'string') throw new AppError(401, 'Authentication required');

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    throw new AppError(401, INVALID_TOKEN);
  }
  if (!UUID.test(payload.sub ?? '') || !UUID.test(payload.sid ?? '')) throw new AppError(401, INVALID_TOKEN);

  const user = await User.findByPk(payload.sub, {
    include: payload.role === 'captain' ? [{ association: 'captainProfile' }] : [],
  });
  if (!user || !user.isActive || user.role !== payload.role) throw new AppError(401, INVALID_TOKEN);
  if (!(await isSessionActive(user.id, payload.sid))) throw new AppError(401, INVALID_TOKEN);

  return {
    user,
    auth: { userId: user.id, role: user.role, sessionId: payload.sid, expiresAt: new Date(payload.exp * 1000) },
  };
}

/** Express middleware: sets req.user and req.auth = { userId, role, sessionId, expiresAt }. */
async function authenticate(req, res, next) {
  const [scheme, token] = (req.headers.authorization || '').split(' ');
  if (scheme !== 'Bearer' || !token) throw new AppError(401, 'Authentication required');
  const { user, auth } = await authenticateAccessToken(token);
  req.user = user;
  req.auth = auth;
  return next();
}

/** Allows only the given roles, using the role loaded from the database. */
const authorizeRoles = (...roles) => (req, res, next) => {
  if (!req.user) return next(new AppError(401, 'Authentication required'));
  if (!roles.includes(req.user.role)) return next(new AppError(403, 'Insufficient permissions'));
  return next();
};

function requireVerifiedMobile(req, res, next) {
  if (!req.user) return next(new AppError(401, 'Authentication required'));
  if (!req.user.phoneVerifiedAt) return next(new AppError(403, 'Mobile number verification required'));
  return next();
}

/** For captain features that need admin approval (status "verified"). */
function requireApprovedCaptain(req, res, next) {
  if (!req.user) return next(new AppError(401, 'Authentication required'));
  if (req.user.role !== 'captain') return next(new AppError(403, 'Insufficient permissions'));
  if (req.user.captainProfile?.verificationStatus !== 'verified') {
    return next(new AppError(403, 'Captain account is not approved'));
  }
  return next();
}

module.exports = { authenticateAccessToken, authenticate, authorizeRoles, requireVerifiedMobile, requireApprovedCaptain };
