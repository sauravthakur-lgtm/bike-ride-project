const { EventEmitter } = require('node:events');

/**
 * In-process notifications about revoked sessions, so long-lived connections
 * (Socket.IO) can be closed immediately instead of waiting for token expiry.
 *
 * 'revoked' payloads:
 *   { userId, sessionId }                 one session
 *   { userId, all: true, exceptSessionId } every session of the user (optionally keeping one)
 */
const sessionEvents = new EventEmitter();

/** Emits after the transaction commits (or now, without one), so rolled-back revocations are not announced. */
function announceRevocation(detail, transaction) {
  const emit = () => sessionEvents.emit('revoked', detail);
  if (transaction) transaction.afterCommit(emit);
  else emit();
}

module.exports = { sessionEvents, announceRevocation };
