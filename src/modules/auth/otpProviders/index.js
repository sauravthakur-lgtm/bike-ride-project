/**
 * OTP delivery provider contract (keep implementations replaceable):
 *
 *   name: string
 *   isAvailable(): boolean
 *     false when the provider cannot deliver (e.g. credentials missing).
 *   unavailableMessage?: string
 *     Client-facing 503 message used when isAvailable() is false.
 *   send({ mobile, otp, purpose, expiresInSeconds }): Promise<{ delivered: boolean, devOtp?: string }>
 *     Resolves only when delivery was accepted (or, for development, deliberately skipped).
 *     Throws OtpDeliveryError otherwise. Must never log the OTP or credentials.
 *
 * To add a provider (e.g. Twilio): create <name>.provider.js exporting a factory,
 * add it to `factories` below and allow <name> in OTP_PROVIDER (src/config/env.js).
 */
const env = require('../../../config/env');
const disabled = require('./disabled.provider');
const { createDevelopmentProvider } = require('./development.provider');
const { createMsg91Provider } = require('./msg91.provider');

const factories = {
  none: () => disabled,
  development: () => createDevelopmentProvider({ nodeEnv: env.NODE_ENV }),
  msg91: () =>
    createMsg91Provider({
      authKey: env.MSG91_AUTH_KEY,
      templateId: env.MSG91_TEMPLATE_ID,
      senderId: env.MSG91_SENDER_ID,
      otpVariable: env.MSG91_OTP_VARIABLE,
      flowUrl: env.MSG91_FLOW_URL,
      timeoutMs: env.MSG91_TIMEOUT_MS,
    }),
};

let configured;
let override = null;

function getOtpProvider() {
  configured ??= factories[env.OTP_PROVIDER]();
  return override ?? configured;
}

/** Automated-test hook: swap in a mock provider (null restores the configured one). */
function setOtpProvider(provider) {
  if (env.NODE_ENV === 'production') throw new Error('OTP provider override is not allowed in production');
  override = provider;
}

module.exports = { getOtpProvider, setOtpProvider };
