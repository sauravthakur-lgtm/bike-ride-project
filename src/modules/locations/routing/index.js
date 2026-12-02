/**
 * Routing provider contract (server-side route distance and duration; clients never supply them):
 *
 *   name: string
 *   isAvailable(): boolean
 *   route({ origin, destination, vehicleType }) -> Promise<{ distanceMeters, durationSeconds }>
 *     origin/destination: { latitude, longitude }. Throws RoutingError with a loggable code:
 *     not_configured | timeout | network_error | http_<status> | invalid_response | no_route.
 *
 * Providers: none (default; estimates return 503) and google (Routes API computeRoutes).
 * Add another by implementing the contract and registering it below.
 */
const env = require('../../../config/env');
const { AppError } = require('../../../utils/appError');
const { distanceMeters: straightLine } = require('../captainLocationGuard');

class RoutingError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'RoutingError';
    this.code = code;
  }
}

const disabled = {
  name: 'none',
  isAvailable: () => false,
  async route() {
    throw new RoutingError('not_configured');
  },
};

const factories = {
  none: () => disabled,
  google: () =>
    // Required lazily so the provider module only loads when selected.
    require('./google.provider').createGoogleRoutesProvider({
      apiKey: env.GOOGLE_MAPS_API_KEY,
      url: env.GOOGLE_ROUTES_URL,
      timeoutMs: env.ROUTING_TIMEOUT_MS,
      twoWheeler: env.GOOGLE_ROUTES_TWO_WHEELER,
    }),
};

let configured;
let override = null;

function getRoutingProvider() {
  configured ??= factories[env.ROUTING_PROVIDER]();
  return override ?? configured;
}

/** Automated-test hook (refused in production). null restores the configured provider. */
function setRoutingProvider(provider) {
  if (env.NODE_ENV === 'production') throw new Error('Routing provider override is not allowed in production');
  override = provider;
}

const MAX_ROUTE_METERS = 2000000;
const MAX_ROUTE_SECONDS = 48 * 3600;
const MAX_AVERAGE_SPEED_MPS = 60;

/** Sanity checks on a provider answer; returns the reason it is unusable, or null. */
function routeProblem(route, origin, destination) {
  if (!route || !Number.isSafeInteger(route.distanceMeters) || !Number.isSafeInteger(route.durationSeconds)) return 'non-integer values';
  if (route.distanceMeters <= 0 || route.distanceMeters > MAX_ROUTE_METERS) return 'distance out of range';
  if (route.durationSeconds <= 0 || route.durationSeconds > MAX_ROUTE_SECONDS) return 'duration out of range';
  // A road route cannot be meaningfully shorter than the straight line between its ends.
  if (route.distanceMeters < 0.9 * straightLine(origin, destination)) return 'distance shorter than straight line';
  if (route.distanceMeters / route.durationSeconds > MAX_AVERAGE_SPEED_MPS) return 'implausible average speed';
  return null;
}

/** Trusted route from the configured provider, or a safe AppError. */
async function getTrustedRoute({ origin, destination, vehicleType }) {
  const provider = getRoutingProvider();
  if (!provider.isAvailable()) {
    throw new AppError(503, 'Fare estimates are not available: no routing provider is configured');
  }
  let route;
  try {
    route = await provider.route({ origin, destination, vehicleType });
  } catch (err) {
    if (err?.code === 'no_route') throw new AppError(422, 'No drivable route was found between pickup and destination');
    console.error(`Routing via "${provider.name}" failed: ${err?.code || err?.name}`);
    throw new AppError(503, 'The route service is temporarily unavailable. Please try again.');
  }
  const problem = routeProblem(route, origin, destination);
  if (problem) {
    console.error(`Routing via "${provider.name}" returned an unusable route: ${problem}`);
    throw new AppError(503, 'The route service is temporarily unavailable. Please try again.');
  }
  if (route.distanceMeters > env.ROUTE_MAX_DISTANCE_METERS) {
    throw new AppError(422, 'Validation failed', [{ field: 'body.destination', message: 'the route to the destination is too long' }]);
  }
  return { distanceMeters: route.distanceMeters, durationSeconds: route.durationSeconds, provider: provider.name };
}

module.exports = { RoutingError, getRoutingProvider, setRoutingProvider, getTrustedRoute, routeProblem };
