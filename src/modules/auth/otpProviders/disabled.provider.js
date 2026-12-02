const { OtpDeliveryError } = require('./otpDeliveryError');

// Used when no SMS provider is configured (OTP_PROVIDER=none). OTP requests then
// fail with 503 instead of pretending an SMS was sent.
module.exports = {
  name: 'none',
  isAvailable: () => false,
  unavailableMessage: 'OTP delivery is not available: no SMS provider is configured',
  async send() {
    throw new OtpDeliveryError('not_configured', 'No OTP delivery provider is configured');
  },
};
