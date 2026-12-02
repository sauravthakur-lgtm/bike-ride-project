// OpenAPI components for the auth module, merged into src/config/swagger.js.
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const str = (extra = {}) => ({ type: 'string', ...extra });
const nullable = (schema) => ({ ...schema, nullable: true });
const dateTime = str({ format: 'date-time' });
const uuid = str({ format: 'uuid' });
const obj = (properties, required) => ({ type: 'object', properties, ...(required && { required }) });
const envelope = (data) =>
  obj({ success: { type: 'boolean', example: true }, message: str(), data }, ['success', 'message']);
const errorResponse = (description, extra = {}) => ({
  description,
  content: { 'application/json': { schema: ref('ErrorResponse') } },
  ...extra,
});

const mobile = str({
  example: '9816012345',
  description: 'Indian mobile number; 10-digit, 0-, 91- or +91-prefixed forms are normalised to +91XXXXXXXXXX',
});
const otp = str({ pattern: '^\\d{6}$', example: '123456' });
const fullName = str({ minLength: 2, maxLength: 100, example: 'Asha Thakur' });
const email = nullable(str({ format: 'email', maxLength: 254 }));
const newPassword = str({
  format: 'password',
  minLength: 8,
  maxLength: 72,
  description: 'At least one letter and one digit; must not contain the mobile number',
});

module.exports = {
  schemas: {
    SafeUser: obj({
      id: uuid,
      fullName: str(),
      mobile: str({ example: '+919816012345' }),
      email,
      role: str({ enum: ['customer', 'captain', 'admin'] }),
      isActive: { type: 'boolean' },
      mobileVerified: { type: 'boolean' },
      mobileVerifiedAt: nullable(dateTime),
      lastLoginAt: nullable(dateTime),
      createdAt: dateTime,
    }),
    CaptainProfile: obj({
      id: uuid,
      verificationStatus: str({ enum: ['pending', 'under_review', 'verified', 'rejected', 'suspended'] }),
      licenceNumber: nullable(str()),
      licenceExpiry: nullable(str({ format: 'date' })),
      isOnline: { type: 'boolean' },
      verifiedAt: nullable(dateTime),
      createdAt: dateTime,
    }),
    CaptainApproval: obj({
      status: str({ example: 'pending' }),
      isApproved: { type: 'boolean', description: 'true only when status is "verified"' },
      rejectionReason: nullable(str()),
    }),
    AuthTokens: obj({
      tokenType: str({ example: 'Bearer' }),
      accessToken: str({ description: 'JWT; send as "Authorization: Bearer <token>"' }),
      accessTokenExpiresIn: { type: 'integer', description: 'Seconds', example: 900 },
      refreshToken: str({ description: 'Opaque; store securely; single use (rotated on refresh)' }),
      refreshTokenExpiresAt: dateTime,
      sessionId: uuid,
    }),
    Session: obj({
      id: uuid,
      current: { type: 'boolean' },
      userAgent: nullable(str()),
      ipAddress: nullable(str()),
      startedAt: dateTime,
      lastUsedAt: nullable(dateTime),
      expiresAt: dateTime,
    }),

    RequestOtpBody: obj({ mobile }, ['mobile']),
    CustomerVerifyOtpBody: obj(
      {
        mobile,
        otp,
        fullName: { ...fullName, description: 'Required when the number has no account yet' },
        password: str({ format: 'password', description: 'Only to keep a password set at registration' }),
      },
      ['mobile', 'otp'],
    ),
    CaptainVerifyOtpBody: obj(
      { mobile, otp, password: str({ format: 'password', description: 'Only to keep a password set at registration' }) },
      ['mobile', 'otp'],
    ),
    CustomerRegisterBody: obj({ fullName, mobile, email, password: newPassword }, ['fullName', 'mobile']),
    CaptainRegisterBody: obj(
      {
        fullName,
        mobile,
        email,
        password: newPassword,
        licenceNumber: str({ example: 'HP0120200001234', description: 'Optional now; send with licenceExpiry' }),
        licenceExpiry: str({ format: 'date', example: '2031-05-01', description: 'Must be in the future' }),
      },
      ['fullName', 'mobile'],
    ),
    LoginBody: obj({ mobile, password: str({ format: 'password' }) }, ['mobile', 'password']),
    RefreshBody: obj({ refreshToken: str() }, ['refreshToken']),
    SetPasswordBody: obj({ newPassword }, ['newPassword']),
    ChangePasswordBody: obj({ currentPassword: str({ format: 'password' }), newPassword }, ['currentPassword', 'newPassword']),
    ResetPasswordBody: obj({ mobile, otp, newPassword }, ['mobile', 'otp', 'newPassword']),
    PasswordChangedResponse: envelope(
      obj({ revokedOtherSessions: { type: 'integer', description: 'Other sessions signed out; this session stays active' } }),
    ),
    PasswordResetResponse: envelope(obj({ revokedSessions: { type: 'integer', description: 'All sessions signed out' } })),

    OtpRequestResponse: envelope(
      obj({
        delivery: str({ description: 'Provider name, e.g. "development"' }),
        expiresInSeconds: { type: 'integer', example: 300 },
        resendAfterSeconds: { type: 'integer', example: 60 },
        devOtp: str({ description: 'Only with OTP_PROVIDER=development and NODE_ENV=development' }),
      }),
    ),
    CustomerAuthResponse: envelope(obj({ user: ref('SafeUser'), isNewUser: { type: 'boolean' }, tokens: ref('AuthTokens') })),
    CaptainAuthResponse: envelope(
      obj({ user: ref('SafeUser'), captainProfile: ref('CaptainProfile'), approval: ref('CaptainApproval'), tokens: ref('AuthTokens') }),
    ),
    RegisterResponse: envelope(
      obj({
        user: ref('SafeUser'),
        captainProfile: { ...ref('CaptainProfile'), description: 'Captains only' },
        approval: { ...ref('CaptainApproval'), description: 'Captains only' },
        nextStep: str({ example: 'verify_mobile' }),
      }),
    ),
    CustomerProfileResponse: envelope(obj({ user: ref('SafeUser') })),
    CaptainProfileResponse: envelope(
      obj({ user: ref('SafeUser'), captainProfile: ref('CaptainProfile'), approval: ref('CaptainApproval') }),
    ),
    TokenResponse: envelope(obj({ tokens: ref('AuthTokens') })),
    SessionsResponse: envelope(obj({ sessions: { type: 'array', items: ref('Session') } })),
    LogoutAllResponse: envelope(obj({ revokedSessions: { type: 'integer' } })),
  },
  responses: {
    ValidationError: errorResponse('Validation failed (422)'),
    Unauthorized: errorResponse('Missing, invalid, expired or revoked token'),
    InvalidOtp: errorResponse('Invalid or expired OTP'),
    InvalidCredentials: errorResponse('Invalid mobile number or password'),
    Forbidden: errorResponse('Not allowed: wrong role, unverified number, disabled or suspended account'),
    Conflict: errorResponse('Mobile number, email or licence number already registered'),
    NotFound: errorResponse('Not found'),
    TooManyRequests: errorResponse('Rate limit, OTP cooldown or hourly OTP cap reached', {
      headers: { 'Retry-After': { schema: { type: 'integer' }, description: 'Seconds (OTP cooldown and cap)' } },
    }),
    OtpDeliveryFailed: errorResponse('The SMS provider failed to deliver the OTP'),
    OtpUnavailable: errorResponse('OTP delivery unavailable: no SMS provider, or its credentials are not configured'),
    WrongCurrentPassword: errorResponse('Current password is incorrect (or another 403 condition)'),
    PasswordStateConflict: errorResponse('Password already set (set-password) or not set yet (change-password)'),
  },
};
