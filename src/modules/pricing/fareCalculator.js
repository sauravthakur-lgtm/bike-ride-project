const { toMinor, formatMinor, divideRoundHalfUp } = require('../../utils/money');

/**
 * Deterministic fare calculation in integer paise.
 *
 *   distanceFare   = perKmRate      × routeDistanceMeters / 1000      (rounded half-up to 1 paisa)
 *   timeFare       = perMinuteRate  × routeDurationSeconds / 60       (rounded half-up to 1 paisa)
 *   tripFare       = baseFare + distanceFare + timeFare
 *   hillAdjustment = tripFare × (hillMultiplier − 1)  only for hill routes, else 0   (half-up)
 *   waitingCharge  = waitingChargePerMinute × waitingMinutes          (0 in estimates)
 *   subtotal       = tripFare + hillAdjustment + waitingCharge
 *   minimumFareAdjustment = max(0, minimumFare − subtotal)
 *   total          = subtotal + minimumFareAdjustment, rounded half-up to a whole rupee
 *   roundingAdjustment = total − (subtotal + minimumFareAdjustment)
 *
 * The multiplier is applied once, to the trip fare only (not to waiting time).
 */
function calculateFare(rates, { distanceMeters, durationSeconds, hillRoute = false, waitingMinutes = 0 }) {
  for (const [name, v] of Object.entries({ distanceMeters, durationSeconds, waitingMinutes })) {
    if (!Number.isSafeInteger(v) || v < 0) throw new TypeError(`${name} must be a non-negative integer`);
  }
  const r = {
    baseFare: toMinor(rates.baseFare),
    perKmRate: toMinor(rates.perKmRate),
    perMinuteRate: toMinor(rates.perMinuteRate),
    minimumFare: toMinor(rates.minimumFare),
    hillMultiplier: toMinor(rates.hillMultiplier), // hundredths: 1.25 -> 125
    waitingChargePerMinute: toMinor(rates.waitingChargePerMinute ?? 0),
  };
  if (Object.values(r).some((v) => v < 0)) throw new TypeError('Pricing values cannot be negative');
  if (r.perKmRate <= 0) throw new TypeError('perKmRate must be positive');
  if (r.hillMultiplier < 100 || r.hillMultiplier > 300) throw new TypeError('hillMultiplier must be between 1.00 and 3.00');

  const distanceFare = divideRoundHalfUp(distanceMeters * r.perKmRate, 1000);
  const timeFare = divideRoundHalfUp(durationSeconds * r.perMinuteRate, 60);
  const tripFare = r.baseFare + distanceFare + timeFare;
  const hillAdjustment = hillRoute ? divideRoundHalfUp(tripFare * (r.hillMultiplier - 100), 100) : 0;
  const waitingCharge = waitingMinutes * r.waitingChargePerMinute;
  const subtotal = tripFare + hillAdjustment + waitingCharge;
  const minimumFareAdjustment = Math.max(0, r.minimumFare - subtotal);
  const beforeRounding = subtotal + minimumFareAdjustment;
  const total = divideRoundHalfUp(beforeRounding, 100) * 100;

  return {
    baseFare: r.baseFare,
    distanceFare,
    timeFare,
    hillAdjustment,
    waitingCharge,
    minimumFareAdjustment,
    roundingAdjustment: total - beforeRounding,
    total,
  };
}

/** Breakdown as decimal strings ("123.45"), with the rates and inputs used, for storage and display. */
function toFareBreakdown(rates, inputs, amounts, currency) {
  const fmt = Object.fromEntries(Object.entries(amounts).map(([k, v]) => [k, formatMinor(v)]));
  return {
    currency,
    ...fmt,
    rates: {
      baseFare: formatMinor(toMinor(rates.baseFare)),
      perKmRate: formatMinor(toMinor(rates.perKmRate)),
      perMinuteRate: formatMinor(toMinor(rates.perMinuteRate)),
      minimumFare: formatMinor(toMinor(rates.minimumFare)),
      hillMultiplier: formatMinor(toMinor(rates.hillMultiplier)),
      waitingChargePerMinute: formatMinor(toMinor(rates.waitingChargePerMinute ?? 0)),
    },
    inputs: {
      distanceMeters: inputs.distanceMeters,
      durationSeconds: inputs.durationSeconds,
      hillRoute: Boolean(inputs.hillRoute),
      waitingMinutes: inputs.waitingMinutes ?? 0,
    },
  };
}

module.exports = { calculateFare, toFareBreakdown };
