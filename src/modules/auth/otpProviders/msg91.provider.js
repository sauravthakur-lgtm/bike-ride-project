const { OtpDeliveryError } = require('./otpDeliveryError');

/**
 * MSG91 adapter (India, DLT). PahadiRide generates the OTP; MSG91 only delivers it
 * through a DLT-approved template whose variable (MSG91_OTP_VARIABLE, default "otp")
 * receives the code. Uses the v5 Flow "send SMS" request:
 *
 *   POST {MSG91_FLOW_URL}            headers: authkey, Content-Type: application/json
 *   { template_id, short_url: "0", [sender], recipients: [{ mobiles: "91XXXXXXXXXX", <otpVariable>: "<otp>" }] }
 *   success: HTTP 2xx and { "type": "success", ... }
 *
 * The OTP travels in the JSON body, never in the URL. NOTE: this request shape follows
 * MSG91's v5 Flow API but has not yet been exercised against a live MSG91 account;
 * confirm it in the MSG91 dashboard/docs before production use.
 */
function createMsg91Provider({ authKey, templateId, senderId, otpVariable = 'otp', flowUrl, timeoutMs = 10000, fetchImpl = fetch }) {
  const configured = Boolean(authKey && templateId && flowUrl);

  return {
    name: 'msg91',
    isAvailable: () => configured,
    unavailableMessage: 'OTP delivery is not available: the SMS provider is not configured',

    async send({ mobile, otp }) {
      if (!configured) throw new OtpDeliveryError('not_configured', 'MSG91 credentials are not configured');

      const body = {
        template_id: templateId,
        short_url: '0',
        recipients: [{ mobiles: mobile.replace(/^\+/, ''), [otpVariable]: otp }],
      };
      if (senderId) body.sender = senderId;

      let res;
      try {
        res = await fetchImpl(flowUrl, {
          method: 'POST',
          headers: { authkey: authKey, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        throw new OtpDeliveryError(timedOut ? 'timeout' : 'network_error', `MSG91 request failed (${timedOut ? 'timeout' : 'network error'})`);
      }

      let payload = null;
      try {
        payload = await res.json();
      } catch {
        // Non-JSON reply: treated as a failure below.
      }
      // Success only when MSG91 explicitly confirms it.
      if (!res.ok || payload?.type !== 'success') {
        throw new OtpDeliveryError(`http_${res.status}`, `MSG91 did not accept the message (HTTP ${res.status})`);
      }
      return { delivered: true };
    },
  };
}

module.exports = { createMsg91Provider };
