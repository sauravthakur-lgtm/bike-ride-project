const RIDE_STATUSES = ['requested', 'searching', 'accepted', 'arriving', 'in_progress', 'completed', 'cancelled'];
const RIDE_ACTORS = ['customer', 'captain', 'admin', 'system'];
const ACTIVE_STATUSES = ['requested', 'searching', 'accepted', 'arriving', 'in_progress'];
const CAPTAIN_ACTIVE_STATUSES = ['accepted', 'arriving', 'in_progress'];
const TERMINAL_STATUSES = ['completed', 'cancelled'];

/**
 * Allowed transitions: action -> { to, from: { [actorRole]: [statuses it may act from] } }.
 * Anything not listed is refused. Completed and cancelled are terminal.
 *
 *   searching -accept-> accepted -arrive-> arriving -start-> in_progress -complete-> completed
 *   cancel: customer (searching, accepted, arriving), assigned captain (accepted, arriving),
 *           admin (any non-terminal), system (requested, searching: no captain found)
 */
const TRANSITIONS = {
  accept: { to: 'accepted', from: { captain: ['searching'] } },
  arrive: { to: 'arriving', from: { captain: ['accepted'] } },
  start: { to: 'in_progress', from: { captain: ['arriving'] } },
  complete: { to: 'completed', from: { captain: ['in_progress'], admin: ['in_progress'] } },
  cancel: {
    to: 'cancelled',
    from: {
      customer: ['requested', 'searching', 'accepted', 'arriving'],
      captain: ['accepted', 'arriving'],
      admin: ACTIVE_STATUSES,
      system: ['requested', 'searching'],
    },
  },
};

/** Column stamped when a ride enters a status. */
const STATUS_TIMESTAMP = {
  searching: 'requestedAt',
  accepted: 'acceptedAt',
  arriving: 'arrivingAt',
  in_progress: 'startedAt',
  completed: 'completedAt',
  cancelled: 'cancelledAt',
};

/** 'allowed' | 'forbidden_actor' (this role may never do it) | 'invalid_state' (not from this status). */
function checkTransition(action, actorRole, fromStatus) {
  const rule = TRANSITIONS[action];
  if (!rule) return 'forbidden_actor';
  const from = rule.from[actorRole];
  if (!from) return 'forbidden_actor';
  return from.includes(fromStatus) ? 'allowed' : 'invalid_state';
}

module.exports = {
  RIDE_STATUSES,
  RIDE_ACTORS,
  ACTIVE_STATUSES,
  CAPTAIN_ACTIVE_STATUSES,
  TERMINAL_STATUSES,
  TRANSITIONS,
  STATUS_TIMESTAMP,
  checkTransition,
};
