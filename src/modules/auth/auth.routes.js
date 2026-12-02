const { Router } = require('express');
const env = require('../../config/env');
const controller = require('./auth.controller');
const schemas = require('./auth.validation');
const { validate } = require('../../middleware/validate.middleware');
const { createRateLimiter } = require('../../middleware/rateLimit.middleware');
const {
  authenticate,
  authorizeRoles,
  requireVerifiedMobile,
} = require('../../middleware/auth.middleware');

const router = Router();

const limit = (message, keyGenerator) =>
  createRateLimiter({
    windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
    limit: env.AUTH_RATE_LIMIT_MAX_REQUESTS,
    message,
    keyGenerator,
  });
// Per client IP.
const otpLimiter = limit('Too many OTP requests. Please try again later.');
const credentialLimiter = limit('Too many attempts. Please try again later.');
const refreshLimiter = limit('Too many token refresh requests. Please try again later.');
// Per account, so one number cannot be attacked from many IPs.
const accountLimiter = limit('Too many sign-in attempts for this number. Please try again later.', (req) => `${req.path}:${req.validated.body.mobile}`);
// Per signed-in user, so a stolen access token cannot brute-force the current password.
const passwordUserLimiter = limit('Too many password attempts. Please try again later.', (req) => `password:${req.auth.userId}`);

for (const role of ['customer', 'captain']) {
  router.post(`/${role}/request-otp`, otpLimiter, validate({ body: schemas.requestOtp }), controller.requestOtp(role));
  router.post(
    `/${role}/verify-otp`,
    otpLimiter,
    validate({ body: role === 'customer' ? schemas.customerVerifyOtp : schemas.captainVerifyOtp }),
    controller.verifyOtp(role),
  );
  router.post(
    `/${role}/register`,
    credentialLimiter,
    validate({ body: role === 'customer' ? schemas.customerRegister : schemas.captainRegister }),
    controller.register(role),
  );
  router.post(`/${role}/login`, credentialLimiter, validate({ body: schemas.login }), accountLimiter, controller.login(role));
  router.get(`/${role}/me`, authenticate, authorizeRoles(role), requireVerifiedMobile, controller.me);
}

// Admins: password sign-in only. There is no admin registration or OTP route;
// admin accounts are created on the server with `npm run admin -- create`.
router.post('/admin/login', credentialLimiter, validate({ body: schemas.login }), accountLimiter, controller.login('admin'));
router.get('/admin/me', authenticate, authorizeRoles('admin'), controller.me);

router.post('/refresh', refreshLimiter, validate({ body: schemas.refresh }), controller.refresh);
router.post('/logout', authenticate, controller.logout);
router.post('/logout-all', authenticate, controller.logoutAll);
router.get('/sessions', authenticate, controller.listSessions);
router.delete('/sessions/:sessionId', authenticate, validate({ params: schemas.sessionParams }), controller.revokeSession);

router.post(
  '/set-password',
  credentialLimiter,
  authenticate,
  authorizeRoles('customer'),
  requireVerifiedMobile,
  validate({ body: schemas.setPassword }),
  passwordUserLimiter,
  controller.setPassword,
);
router.post(
  '/change-password',
  credentialLimiter,
  authenticate,
  requireVerifiedMobile,
  validate({ body: schemas.changePassword }),
  passwordUserLimiter,
  controller.changePassword,
);
router.post('/forgot-password/request-otp', otpLimiter, validate({ body: schemas.requestOtp }), controller.requestPasswordReset);
router.post('/forgot-password/reset', otpLimiter, validate({ body: schemas.resetPassword }), accountLimiter, controller.resetPassword);

module.exports = router;

/**
 * @openapi
 * tags:
 *   - name: Customer Auth
 *     description: Customer sign-up and sign-in. OTP is the primary method; password login works once the number is verified.
 *   - name: Captain Auth
 *     description: Captain sign-up and sign-in. New captains are "pending" until an admin approves them.
 *   - name: Sessions
 *     description: Refresh-token rotation, logout and session management (any role).
 *   - name: Password
 *     description: >
 *       Set, change and reset passwords. New passwords need 8-72 characters with at least one
 *       letter and one digit, and must not contain the mobile number.
 *
 * /auth/customer/request-otp:
 *   post:
 *     tags: [Customer Auth]
 *     summary: Request a sign-in OTP
 *     description: >
 *       Same response whether or not the number has an account. New numbers can sign up
 *       with the OTP. Limited by resend cooldown, an hourly cap per number and per-IP rate limiting.
 *       Returns 503 when no SMS provider is configured.
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/RequestOtpBody' } } } }
 *     responses:
 *       200: { description: OTP issued, content: { application/json: { schema: { $ref: '#/components/schemas/OtpRequestResponse' } } } }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *       502: { $ref: '#/components/responses/OtpDeliveryFailed' }
 *       503: { $ref: '#/components/responses/OtpUnavailable' }
 *
 * /auth/customer/verify-otp:
 *   post:
 *     tags: [Customer Auth]
 *     summary: Verify the OTP and sign in (creates the account if needed)
 *     description: >
 *       Wrong codes count towards OTP_MAX_ATTEMPTS, after which the OTP is invalidated.
 *       A new number needs fullName (422 without it; the OTP stays valid).
 *       For an account registered with a password, send the same password on this first
 *       verification to keep it; otherwise it is discarded.
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/CustomerVerifyOtpBody' } } } }
 *     responses:
 *       200: { description: Signed in, content: { application/json: { schema: { $ref: '#/components/schemas/CustomerAuthResponse' } } } }
 *       201: { description: Account created and signed in, content: { application/json: { schema: { $ref: '#/components/schemas/CustomerAuthResponse' } } } }
 *       401: { $ref: '#/components/responses/InvalidOtp' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /auth/customer/register:
 *   post:
 *     tags: [Customer Auth]
 *     summary: Register a customer (no tokens until the mobile number is verified)
 *     description: The role is always "customer"; any role field in the body is ignored.
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/CustomerRegisterBody' } } } }
 *     responses:
 *       201: { description: Registered, content: { application/json: { schema: { $ref: '#/components/schemas/RegisterResponse' } } } }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /auth/customer/login:
 *   post:
 *     tags: [Customer Auth]
 *     summary: Sign in with mobile number and password
 *     description: Wrong number, wrong password and wrong role all return the same 401.
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/LoginBody' } } } }
 *     responses:
 *       200: { description: Signed in, content: { application/json: { schema: { $ref: '#/components/schemas/CustomerAuthResponse' } } } }
 *       401: { $ref: '#/components/responses/InvalidCredentials' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /auth/customer/me:
 *   get:
 *     tags: [Customer Auth]
 *     summary: Current customer profile
 *     description: Requires a customer access token with a verified mobile number.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Profile, content: { application/json: { schema: { $ref: '#/components/schemas/CustomerProfileResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /auth/captain/request-otp:
 *   post:
 *     tags: [Captain Auth]
 *     summary: Request a sign-in OTP for a registered captain
 *     description: Only registered, non-suspended captains receive an OTP, but every number gets the same response.
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/RequestOtpBody' } } } }
 *     responses:
 *       200: { description: OTP issued, content: { application/json: { schema: { $ref: '#/components/schemas/OtpRequestResponse' } } } }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *       502: { $ref: '#/components/responses/OtpDeliveryFailed' }
 *       503: { $ref: '#/components/responses/OtpUnavailable' }
 *
 * /auth/captain/verify-otp:
 *   post:
 *     tags: [Captain Auth]
 *     summary: Verify the OTP and sign in
 *     description: >
 *       Verifies the mobile number. Pending, under-review and rejected captains get tokens
 *       for onboarding and profile endpoints only; suspended captains are refused (403).
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/CaptainVerifyOtpBody' } } } }
 *     responses:
 *       200: { description: Signed in, content: { application/json: { schema: { $ref: '#/components/schemas/CaptainAuthResponse' } } } }
 *       401: { $ref: '#/components/responses/InvalidOtp' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /auth/captain/register:
 *   post:
 *     tags: [Captain Auth]
 *     summary: Register a captain (user and pending captain profile, in one transaction)
 *     description: Approval status always starts as "pending"; status or role fields in the body are ignored.
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/CaptainRegisterBody' } } } }
 *     responses:
 *       201: { description: Registered, content: { application/json: { schema: { $ref: '#/components/schemas/RegisterResponse' } } } }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /auth/captain/login:
 *   post:
 *     tags: [Captain Auth]
 *     summary: Sign in with mobile number and password
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/LoginBody' } } } }
 *     responses:
 *       200: { description: Signed in, content: { application/json: { schema: { $ref: '#/components/schemas/CaptainAuthResponse' } } } }
 *       401: { $ref: '#/components/responses/InvalidCredentials' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /auth/captain/me:
 *   get:
 *     tags: [Captain Auth]
 *     summary: Current captain profile and approval status
 *     description: Any captain status may call this, including pending.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Profile, content: { application/json: { schema: { $ref: '#/components/schemas/CaptainProfileResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /auth/admin/login:
 *   post:
 *     tags: [Admin]
 *     summary: Admin sign-in (mobile number and password)
 *     description: >
 *       There is no public admin registration; admins are created on the server with
 *       `npm run admin -- create`. Wrong number, password or role all return the same 401.
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/LoginBody' } } } }
 *     responses:
 *       200: { description: Signed in, content: { application/json: { schema: { $ref: '#/components/schemas/CustomerAuthResponse' } } } }
 *       401: { $ref: '#/components/responses/InvalidCredentials' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /auth/admin/me:
 *   get:
 *     tags: [Admin]
 *     summary: Current admin profile
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Profile, content: { application/json: { schema: { $ref: '#/components/schemas/CustomerProfileResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /auth/refresh:
 *   post:
 *     tags: [Sessions]
 *     summary: Rotate a refresh token
 *     description: >
 *       Returns a new access token and refresh token for the same session and revokes the one sent.
 *       Sending an already-rotated token again revokes the whole session.
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/RefreshBody' } } } }
 *     responses:
 *       200: { description: New tokens, content: { application/json: { schema: { $ref: '#/components/schemas/TokenResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /auth/logout:
 *   post:
 *     tags: [Sessions]
 *     summary: Sign out of the current session
 *     description: Revokes the session's refresh token; its access tokens stop working immediately.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Signed out, content: { application/json: { schema: { $ref: '#/components/schemas/SuccessResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /auth/logout-all:
 *   post:
 *     tags: [Sessions]
 *     summary: Sign out of every session
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: All sessions revoked, content: { application/json: { schema: { $ref: '#/components/schemas/LogoutAllResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /auth/sessions:
 *   get:
 *     tags: [Sessions]
 *     summary: List active sessions
 *     description: Token values and hashes are never returned.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Active sessions, content: { application/json: { schema: { $ref: '#/components/schemas/SessionsResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /auth/sessions/{sessionId}:
 *   delete:
 *     tags: [Sessions]
 *     summary: Revoke one of your sessions
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: sessionId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Session revoked, content: { application/json: { schema: { $ref: '#/components/schemas/SuccessResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *
 * /auth/set-password:
 *   post:
 *     tags: [Password]
 *     summary: Set a first password (customers who signed up with OTP)
 *     description: >
 *       Customer token with a verified mobile number required. Fails with 409 if a password
 *       already exists. Revokes the account's other sessions; the calling session stays signed in.
 *       Rate limited per IP and per user.
 *     security: [{ bearerAuth: [] }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/SetPasswordBody' } } } }
 *     responses:
 *       200: { description: Password set, content: { application/json: { schema: { $ref: '#/components/schemas/PasswordChangedResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       409: { $ref: '#/components/responses/PasswordStateConflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /auth/change-password:
 *   post:
 *     tags: [Password]
 *     summary: Change the password (current password required)
 *     description: >
 *       Any signed-in role. The new password must differ from the current one. Revokes the
 *       account's other sessions; the calling session stays signed in. 403 if the current
 *       password is wrong; 409 if no password is set yet (use set-password or forgot-password).
 *       Rate limited per IP and per user.
 *     security: [{ bearerAuth: [] }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/ChangePasswordBody' } } } }
 *     responses:
 *       200: { description: Password changed, content: { application/json: { schema: { $ref: '#/components/schemas/PasswordChangedResponse' } } } }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/WrongCurrentPassword' }
 *       409: { $ref: '#/components/responses/PasswordStateConflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /auth/forgot-password/request-otp:
 *   post:
 *     tags: [Password]
 *     summary: Request a password-reset OTP
 *     description: >
 *       Uses the PASSWORD_RESET OTP purpose: separate from sign-in OTPs, so neither kind can be
 *       used for the other. Same response for every number; only verified, active customer and
 *       captain accounts receive a code. Same cooldown, hourly cap and rate limits as sign-in OTPs.
 *       The code is never returned outside development.
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/RequestOtpBody' } } } }
 *     responses:
 *       200: { description: OTP issued, content: { application/json: { schema: { $ref: '#/components/schemas/OtpRequestResponse' } } } }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *       502: { $ref: '#/components/responses/OtpDeliveryFailed' }
 *       503: { $ref: '#/components/responses/OtpUnavailable' }
 *
 * /auth/forgot-password/reset:
 *   post:
 *     tags: [Password]
 *     summary: Reset the password with the PASSWORD_RESET OTP
 *     description: >
 *       Consumes the OTP (single use; wrong codes count towards OTP_MAX_ATTEMPTS), sets the new
 *       password and signs the account out everywhere. No tokens are returned; sign in afterwards.
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/ResetPasswordBody' } } } }
 *     responses:
 *       200: { description: Password reset, content: { application/json: { schema: { $ref: '#/components/schemas/PasswordResetResponse' } } } }
 *       401: { $ref: '#/components/responses/InvalidOtp' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 */
