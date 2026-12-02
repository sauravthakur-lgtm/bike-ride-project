const { RoutingError } = require('./index');

/**
 * Google Maps Platform Routes API (computeRoutes, v2):
 *   POST {GOOGLE_ROUTES_URL}  headers X-Goog-Api-Key, X-Goog-FieldMask: routes.distanceMeters,routes.duration
 *   body { origin: { location: { latLng } }, destination: { ... }, travelMode }
 *   response { routes: [{ distanceMeters: 772, duration: "165s" }] }; no routes = no route found.
 * Bikes and scooties use TWO_WHEELER unless GOOGLE_ROUTES_TWO_WHEELER=false (then DRIVE).
 * Not yet exercised against a live key: confirm TWO_WHEELER availability for your project and region.
 */
function createGoogleRoutesProvider({ apiKey, url, timeoutMs = 8000, twoWheeler = true, fetchImpl = fetch }) {
  const point = ({ latitude, longitude }) => ({ location: { latLng: { latitude, longitude } } });

  return {
    name: 'google',
    isAvailable: () => Boolean(apiKey && url),

    async route({ origin, destination, vehicleType }) {
      if (!apiKey) throw new RoutingError('not_configured');
      let res;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': apiKey,
            'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration',
          },
          body: JSON.stringify({
            origin: point(origin),
            destination: point(destination),
            travelMode: vehicleType !== 'car' && twoWheeler ? 'TWO_WHEELER' : 'DRIVE',
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        throw new RoutingError(timedOut ? 'timeout' : 'network_error');
      }
      let payload = null;
      try {
        payload = await res.json();
      } catch {
        // handled below
      }
      if (!res.ok) throw new RoutingError(`http_${res.status}`);
      if (!payload || typeof payload !== 'object') throw new RoutingError('invalid_response');
      if (payload.routes !== undefined && !Array.isArray(payload.routes)) throw new RoutingError('invalid_response');
      const route = payload.routes?.[0];
      if (!route) throw new RoutingError('no_route');

      // proto3 JSON may omit zero values.
      const distanceMeters = route.distanceMeters ?? 0;
      const duration = /^(\d+(?:\.\d{1,9})?)s$/.exec(route.duration ?? '0s');
      if (!Number.isSafeInteger(distanceMeters) || !duration) throw new RoutingError('invalid_response');
      return { distanceMeters, durationSeconds: Math.round(Number(duration[1])) };
    },
  };
}

module.exports = { createGoogleRoutesProvider };
