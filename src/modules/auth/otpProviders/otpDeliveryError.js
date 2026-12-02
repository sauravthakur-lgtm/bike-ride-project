/** Delivery failure. `code` is safe to log; the message must never contain the OTP or credentials. */
class OtpDeliveryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OtpDeliveryError';
    this.code = code;
  }
}

module.exports = { OtpDeliveryError };
