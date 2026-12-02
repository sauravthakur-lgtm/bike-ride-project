const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { Op } = require('sequelize');
const env = require('../../config/env');
const { sequelize, User, RefreshToken } = require('../../database/models');
const { AppError } = require('../../utils/appError');
const { signAccessToken } = require('../../utils/jwt');
const { getSignInBlock } = require('./accountStatus');
const { announceRevocation } = require('./sessionEvents');

const DAY_MS = 86400000;
const INVALID_REFRESH = 'Invalid or expired refresh token';

/** 256-bit opaque token, base64url (43 characters). */
const generateRefreshToken = () => crypto.randomBytes(32).toString('base64url');

/** Keyed SHA-256: only this digest is stored. */
const hashRefreshToken = (token) => crypto.createHmac('sha256', env.JWT_REFRESH_SECRET).update(token).digest('hex');

/** 'valid' | 'reuse' (an already-rotated token came back) | 'revoked' | 'expired' | 'invalid'. */
function evaluateRefreshRecord(record, now = new Date()) {
  if (!record) return 'invalid';
  if (record.revokedAt) return record.revokedReason === 'rotated' ? 'reuse' : 'revoked';
  if (record.expiresAt <= now) return 'expired';
  return 'valid';
}

function buildTokens(user, sessionId, refreshToken, refreshTokenExpiresAt) {
  const accessToken = signAccessToken({ userId: user.id, role: user.role, sessionId });
  const { iat, exp } = jwt.decode(accessToken);
  return {
    tokenType: 'Bearer',
    accessToken,
    accessTokenExpiresIn: exp - iat,
    refreshToken,
    refreshTokenExpiresAt,
    sessionId,
  };
}

async function insertRefreshToken({ user, familyId, meta = {}, transaction }) {
  const refreshToken = generateRefreshToken();
  const now = new Date();
  const record = await RefreshToken.create(
    {
      userId: user.id,
      familyId,
      tokenHash: hashRefreshToken(refreshToken),
      expiresAt: new Date(now.getTime() + env.JWT_REFRESH_TTL_DAYS * DAY_MS),
      lastUsedAt: now,
      userAgent: meta.userAgent ?? null,
      ipAddress: meta.ipAddress ?? null,
    },
    { transaction },
  );
  return { record, tokens: buildTokens(user, familyId, refreshToken, record.expiresAt) };
}

/** Starts a new session (token family) and returns its tokens. */
async function createSession(user, meta, transaction) {
  const { tokens } = await insertRefreshToken({ user, familyId: crypto.randomUUID(), meta, transaction });
  return tokens;
}

async function revokeFamily({ userId, familyId }, reason, transaction) {
  const [count] = await RefreshToken.update(
    { revokedAt: new Date(), revokedReason: reason },
    { where: { familyId, revokedAt: null }, transaction },
  );
  announceRevocation({ userId, sessionId: familyId }, transaction);
  return count;
}

/**
 * Exchanges a refresh token for new tokens in the same session. The presented token
 * is revoked; presenting it again revokes the whole session (replay protection).
 */
async function rotateRefreshToken(refreshToken, meta) {
  const outcome = await sequelize.transaction(async (transaction) => {
    const record = await RefreshToken.findOne({
      where: { tokenHash: hashRefreshToken(refreshToken) },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    const state = evaluateRefreshRecord(record);

    if (state === 'reuse') {
      await revokeFamily(record, 'reuse_detected', transaction);
      return { state, familyId: record.familyId };
    }
    if (state === 'expired') {
      await record.update({ revokedAt: new Date(), revokedReason: 'expired' }, { transaction });
      return { state };
    }
    if (state !== 'valid') return { state };

    const user = await User.findByPk(record.userId, { include: [{ association: 'captainProfile' }], transaction });
    const block = getSignInBlock(user);
    if (block) {
      await revokeFamily(record, 'account_disabled', transaction);
      return { state: 'blocked', error: block };
    }

    const next = await insertRefreshToken({ user, familyId: record.familyId, meta, transaction });
    await record.update(
      { revokedAt: new Date(), revokedReason: 'rotated', replacedById: next.record.id, lastUsedAt: new Date() },
      { transaction },
    );
    return { state, user, tokens: next.tokens };
  });

  if (outcome.state === 'reuse') {
    console.warn(`Refresh token reuse detected; session ${outcome.familyId} revoked`);
  }
  if (outcome.error) throw outcome.error;
  if (outcome.state !== 'valid') throw new AppError(401, INVALID_REFRESH);
  return { user: outcome.user, tokens: outcome.tokens };
}

async function isSessionActive(userId, sessionId) {
  const count = await RefreshToken.count({
    where: { userId, familyId: sessionId, revokedAt: null, expiresAt: { [Op.gt]: new Date() } },
  });
  return count > 0;
}

/** Revokes one of the user's sessions. Returns the number of tokens revoked. */
async function revokeSession(userId, sessionId, reason) {
  const [count] = await RefreshToken.update(
    { revokedAt: new Date(), revokedReason: reason },
    { where: { userId, familyId: sessionId, revokedAt: null } },
  );
  if (count) announceRevocation({ userId, sessionId });
  return count;
}

/** Revokes every session of the user, optionally keeping one. Returns sessions revoked. */
async function revokeAllSessions(userId, { reason = 'logout_all', exceptSessionId, transaction } = {}) {
  const where = { userId, revokedAt: null };
  if (exceptSessionId) where.familyId = { [Op.ne]: exceptSessionId };
  const [count] = await RefreshToken.update({ revokedAt: new Date(), revokedReason: reason }, { where, transaction });
  announceRevocation({ userId, all: true, exceptSessionId }, transaction);
  return count;
}

async function listSessions(userId, currentSessionId) {
  const rows = await sequelize.query(
    `SELECT t.family_id, t.user_agent, host(t.ip_address) AS ip_address, t.last_used_at, t.expires_at,
            (SELECT min(f.created_at) FROM refresh_tokens f WHERE f.family_id = t.family_id) AS started_at
       FROM refresh_tokens t
      WHERE t.user_id = :userId AND t.revoked_at IS NULL AND t.expires_at > now()
      ORDER BY t.last_used_at DESC NULLS LAST`,
    { replacements: { userId }, type: sequelize.QueryTypes.SELECT },
  );
  return rows.map((r) => ({
    id: r.family_id,
    current: r.family_id === currentSessionId,
    userAgent: r.user_agent,
    ipAddress: r.ip_address,
    startedAt: r.started_at,
    lastUsedAt: r.last_used_at,
    expiresAt: r.expires_at,
  }));
}

module.exports = {
  generateRefreshToken,
  hashRefreshToken,
  evaluateRefreshRecord,
  createSession,
  rotateRefreshToken,
  isSessionActive,
  revokeSession,
  revokeAllSessions,
  listSessions,
};
