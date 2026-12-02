const { Server } = require('socket.io');
const env = require('../config/env');
const { authenticateAccessToken } = require('../middleware/auth.middleware');
const { getSignInBlock } = require('../modules/auth/accountStatus');
const { sessionEvents } = require('../modules/auth/sessionEvents');
const { rideEvents } = require('../modules/rides/rideEvents');
const { touchPresence } = require('../modules/captains/captainAvailability.service');
const { createRideTracking } = require('./rideTracking.socket');

/**
 * Socket.IO with the same authentication as the HTTP API.
 *
 * Connect with `auth: { token: <access token> }`. Identity (user, role, session) comes
 * only from the verified token and the database; anything else the client sends is ignored.
 * Rejected handshakes get a connect_error whose message is safe to show.
 *
 * A connected socket is closed (after an `auth:expired` / `auth:revoked` event) when:
 *   - its access token expires (reconnect with a refreshed token);
 *   - its session is revoked (logout, logout-all, password change/reset, refresh-token reuse);
 *   - a periodic re-check on an incoming event finds the account disabled, suspended,
 *     its role changed or its session gone.
 *
 * Rooms (server-side only; clients cannot join rooms): `user:<userId>`, `session:<sessionId>`,
 * and `role:captain` / `role:admin` for those roles. There is no room shared by customers.
 *
 * Ride notifications (`ride:requested`, `ride:accepted`, `ride:status:updated`, `ride:cancelled`)
 * go only to the ride's customer, its assigned captain and admins.
 * Live GPS tracking events are handled in rideTracking.socket.js.
 * Captain presence: connecting and disconnecting update `last_seen_at`; going offline after a
 * disconnect is left to the presence sweep, so brief network drops do not take a captain offline.
 */

/** Authenticates like HTTP, and additionally refuses accounts that may not sign in (disabled, suspended). */
async function authenticateSocketToken(token) {
  const result = await authenticateAccessToken(token);
  const block = getSignInBlock(result.user);
  if (block) throw block;
  return result;
}

function toConnectError(err) {
  // AppError messages are written to be shown; anything else (e.g. database down) is not.
  const error = new Error(err?.name === 'AppError' ? err.message : 'Authentication is temporarily unavailable');
  error.data = { status: err?.name === 'AppError' ? err.status : 503 };
  return error;
}

function closeSocket(socket, event, message) {
  if (!socket.connected) return;
  socket.emit(event, { message });
  socket.disconnect(true);
}

function initSocket(httpServer) {
  const io = new Server(httpServer, { cors: { origin: env.CORS_ORIGINS } });
  const recheckMs = env.SOCKET_AUTH_RECHECK_SECONDS * 1000;
  const rideTracking = createRideTracking(io);

  io.use(async (socket, next) => {
    try {
      const { auth } = await authenticateSocketToken(socket.handshake.auth?.token);
      socket.data.user = { id: auth.userId, role: auth.role, sessionId: auth.sessionId };
      socket.data.tokenExpiresAt = auth.expiresAt;
      socket.data.checkedAt = Date.now();
      next();
    } catch (err) {
      if (err?.name !== 'AppError') console.error(`Socket authentication error: ${err?.name}: ${err?.message}`);
      next(toConnectError(err));
    }
  });

  io.on('connection', (socket) => {
    const { id: userId, sessionId, role } = socket.data.user;
    const rooms = [`user:${userId}`, `session:${sessionId}`];
    if (role === 'captain' || role === 'admin') rooms.push(`role:${role}`);
    socket.join(rooms);

    if (role === 'captain') {
      const touch = () =>
        touchPresence(userId).catch((err) => console.error(`Captain presence update failed: ${err.name}: ${err.message}`));
      touch();
      socket.once('disconnect', touch);
    }

    rideTracking.registerSocket(socket);

    const expiryTimer = setTimeout(
      () => closeSocket(socket, 'auth:expired', 'Access token expired; reconnect with a refreshed token'),
      Math.max(0, socket.data.tokenExpiresAt.getTime() - Date.now()),
    );
    socket.once('disconnect', () => clearTimeout(expiryTimer));

    // Re-check account and session state before handling incoming events.
    socket.use(async (packet, next) => {
      if (Date.now() - socket.data.checkedAt < recheckMs) return next();
      try {
        await authenticateSocketToken(socket.handshake.auth?.token);
        socket.data.checkedAt = Date.now();
        return next();
      } catch (err) {
        if (err?.name !== 'AppError') {
          console.error(`Socket re-authentication error: ${err?.name}: ${err?.message}`);
          return next(new Error('Temporarily unavailable'));
        }
        return closeSocket(socket, 'auth:revoked', err.message);
      }
    });
  });

  const onRevoked = ({ userId, sessionId, all, exceptSessionId }) => {
    let target = all ? io.in(`user:${userId}`) : io.in(`session:${sessionId}`);
    if (all && exceptSessionId) target = target.except(`session:${exceptSessionId}`);
    target.emit('auth:revoked', { message: 'Session ended' });
    target.disconnectSockets(true);
  };
  sessionEvents.on('revoked', onRevoked);

  const onRideEvent = ({ event, payload, recipients }) => {
    let target = io.to('role:admin');
    for (const userId of recipients) target = target.to(`user:${userId}`);
    target.emit(event, payload);
  };
  rideEvents.on('notify', onRideEvent);

  httpServer.once('close', () => {
    sessionEvents.off('revoked', onRevoked);
    rideEvents.off('notify', onRideEvent);
    rideTracking.close();
  });

  return io;
}

/** User ids of captains with at least one connected socket in this process. */
async function connectedCaptainUserIds(io) {
  return [...new Set((await io.in('role:captain').fetchSockets()).map((s) => s.data.user.id))];
}

module.exports = { initSocket, authenticateSocketToken, connectedCaptainUserIds };
