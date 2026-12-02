const EARTH_RADIUS_M = 6371008.8;

/** Great-circle distance in metres. */
function distanceMeters(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Per-captain, in-memory admission control for live location fixes (already
 * validated by location.validation). Decides whether a fix is accepted, and
 * whether it should also be written to the database; most fixes are only relayed.
 *
 * Rejection codes: RATE_LIMITED, STALE, FUTURE_TIMESTAMP, OUT_OF_ORDER, IMPLAUSIBLE_JUMP.
 * State is per process and only for captains currently sending; call forget() on disconnect.
 */
class CaptainLocationGuard {
  constructor({
    minIntervalMs = 2000, // at most one accepted fix per 2 s per captain
    maxAgeMs = 30000, // fixes older than 30 s are not "live"
    maxFutureSkewMs = 5000, // tolerated device clock skew
    maxSpeedMps = 70, // implied speed between fixes above this is a GPS jump or spoof
    persistIntervalMs = 15000, // write the latest fix at most every 15 s ...
    persistDistanceMeters = 50, // ... unless the captain moved at least 50 m
    now = () => Date.now(),
  } = {}) {
    Object.assign(this, { minIntervalMs, maxAgeMs, maxFutureSkewMs, maxSpeedMps, persistIntervalMs, persistDistanceMeters, now });
    this.state = new Map();
  }

  /** @returns {{ ok: true, persist: boolean } | { ok: false, code: string }} */
  check(captainId, fix) {
    const now = this.now();
    const recordedAt = new Date(fix.recordedAt).getTime();
    const last = this.state.get(captainId);

    if (last && now - last.acceptedAt < this.minIntervalMs) return { ok: false, code: 'RATE_LIMITED' };
    if (recordedAt > now + this.maxFutureSkewMs) return { ok: false, code: 'FUTURE_TIMESTAMP' };
    if (now - recordedAt > this.maxAgeMs) return { ok: false, code: 'STALE' };
    if (last) {
      if (recordedAt <= last.recordedAt) return { ok: false, code: 'OUT_OF_ORDER' };
      const seconds = (recordedAt - last.recordedAt) / 1000;
      if (distanceMeters(last, fix) / seconds > this.maxSpeedMps) return { ok: false, code: 'IMPLAUSIBLE_JUMP' };
    }

    const persist =
      !last?.persisted ||
      now - last.persisted.at >= this.persistIntervalMs ||
      distanceMeters(last.persisted, fix) >= this.persistDistanceMeters;

    this.state.set(captainId, {
      acceptedAt: now,
      recordedAt,
      latitude: fix.latitude,
      longitude: fix.longitude,
      persisted: persist ? { at: now, latitude: fix.latitude, longitude: fix.longitude } : last.persisted,
    });
    return { ok: true, persist };
  }

  forget(captainId) {
    this.state.delete(captainId);
  }
}

module.exports = { CaptainLocationGuard, distanceMeters };
