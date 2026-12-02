const { UniqueConstraintError } = require('sequelize');
const env = require('../../config/env');
const { sequelize, User, CaptainProfile } = require('../../database/models');
const { AppError } = require('../../utils/appError');
const otpService = require('./otp.service');
const tokenService = require('./token.service');
const { getSignInBlock } = require('./accountStatus');

const OTP_PURPOSE = { customer: 'customer_auth', captain: 'captain_auth' };
const PASSWORD_RESET_PURPOSE = 'password_reset';
const RESETTABLE_ROLES = ['customer', 'captain'];
const INVALID_OTP = 'Invalid or expired OTP';
const INVALID_CREDENTIALS = 'Invalid mobile number or password';
const UNIQUE_FIELDS = { phone: 'mobile', email: 'email', licence_number: 'licenceNumber' };

function findUserByMobile(mobile, options = {}) {
  return User.scope('withPassword').findOne({
    where: { phone: mobile },
    include: [{ association: 'captainProfile' }],
    ...options,
  });
}

function passwordError(field, message) {
  return new AppError(422, 'Validation failed', [{ field, message }]);
}

/** Checks that need account context; the format policy lives in auth.validation.js. */
function assertPasswordAllowed(password, mobile, field) {
  if (mobile && password.includes(mobile.slice(-10))) {
    throw passwordError(field, 'Password must not contain your mobile number');
  }
}

function duplicateError(err) {
  // Use column names only; err.fields also holds the submitted values.
  const fields = Object.keys(err.fields ?? {}).map((f) => UNIQUE_FIELDS[f] ?? f);
  return new AppError(
    409,
    'An account with these details already exists',
    fields.map((field) => ({ field: `body.${field}`, message: `${field} is already registered` })),
  );
}

/** Same response whether or not the number can sign in; only eligible numbers get the OTP. */
async function requestOtp(role, mobile) {
  const user = await findUserByMobile(mobile);
  const eligible = user
    ? user.role === role && !getSignInBlock(user)
    : role === 'customer' && env.CUSTOMER_OTP_SIGNUP_ENABLED;
  return otpService.issueOtp({
    mobile,
    purpose: OTP_PURPOSE[role],
    userId: eligible && user ? user.id : null,
    deliver: eligible,
  });
}

/**
 * Verifies an OTP and signs the user in. A customer without an account is created
 * (fullName required). Errors are returned from the transaction rather than thrown,
 * so failed-attempt counters and OTP consumption are committed.
 */
async function verifyOtp(role, { mobile, otp, fullName, password }, meta) {
  const outcome = await sequelize.transaction(async (transaction) => {
    const check = await otpService.checkOtp({ mobile, purpose: OTP_PURPOSE[role], otp }, transaction);
    if (!check.ok) return { error: new AppError(401, INVALID_OTP) };

    const now = new Date();
    const consume = () => check.record.update({ consumedAt: now }, { transaction });
    let user = await findUserByMobile(mobile, { transaction });
    let isNewUser = false;

    if (!user) {
      if (role !== 'customer' || !env.CUSTOMER_OTP_SIGNUP_ENABLED) {
        await consume();
        return { error: new AppError(401, INVALID_OTP) };
      }
      if (!fullName) {
        // OTP left unconsumed so the client can retry with a name.
        return {
          error: new AppError(422, 'Validation failed', [
            { field: 'body.fullName', message: 'fullName is required to create a new account' },
          ]),
        };
      }
      user = await User.create({ fullName, phone: mobile, role: 'customer', phoneVerifiedAt: now }, { transaction });
      isNewUser = true;
    } else {
      if (user.role !== role) {
        await consume();
        return { error: new AppError(403, `This mobile number is not registered as a ${role}`) };
      }
      const block = getSignInBlock(user);
      if (block) {
        await consume();
        return { error: block };
      }
      if (!user.phoneVerifiedAt) {
        // First verification: whoever registered may not own the number. Keep the
        // registration password only if the verifier proves they set it.
        if (user.passwordHash && !(password && (await user.verifyPassword(password)))) user.passwordHash = null;
        user.phoneVerifiedAt = now;
      }
    }

    await consume();
    user.lastLoginAt = now;
    await user.save({ transaction });
    const tokens = await tokenService.createSession(user, meta, transaction);
    return { user, tokens, isNewUser };
  });

  if (outcome.error) throw outcome.error;
  return outcome;
}

/** Creates an unverified account; a captain also gets a pending profile, atomically. */
async function register(role, { fullName, mobile, email, password, licenceNumber, licenceExpiry }) {
  if (password) assertPasswordAllowed(password, mobile, 'body.password');
  const passwordHash = password ? await User.hashPassword(password) : null;
  try {
    return await sequelize.transaction(async (transaction) => {
      const user = await User.create(
        { fullName, phone: mobile, email: email ?? null, passwordHash, role },
        { transaction },
      );
      const captainProfile =
        role === 'captain'
          ? await CaptainProfile.create(
              {
                userId: user.id,
                licenceNumber: licenceNumber ?? null,
                licenceExpiry: licenceExpiry ? licenceExpiry.toISOString().slice(0, 10) : null,
              },
              { transaction },
            )
          : null;
      return { user, captainProfile };
    });
  } catch (err) {
    if (err instanceof UniqueConstraintError) throw duplicateError(err);
    throw err;
  }
}

async function login(role, { mobile, password }, meta) {
  const user = await findUserByMobile(mobile);
  const passwordOk = user ? await user.verifyPassword(password) : await User.verifyDummyPassword(password);
  if (!user || !passwordOk || user.role !== role) throw new AppError(401, INVALID_CREDENTIALS);

  if (!user.phoneVerifiedAt) {
    throw new AppError(403, 'Mobile number is not verified. Sign in with an OTP to verify it.');
  }
  const block = getSignInBlock(user);
  if (block) throw block;

  const tokens = await sequelize.transaction(async (transaction) => {
    user.lastLoginAt = new Date();
    await user.save({ transaction });
    return tokenService.createSession(user, meta, transaction);
  });
  return { user, tokens };
}

/**
 * First password for an account that has none (OTP sign-up). The account's other
 * sessions are revoked; the calling session is kept.
 */
async function setPassword(userId, sessionId, newPassword) {
  const outcome = await sequelize.transaction(async (transaction) => {
    const user = await User.scope('withPassword').findByPk(userId, { lock: transaction.LOCK.UPDATE, transaction });
    if (user.passwordHash) {
      return { error: new AppError(409, 'A password is already set. Use change-password instead.') };
    }
    assertPasswordAllowed(newPassword, user.phone, 'body.newPassword');
    user.passwordHash = await User.hashPassword(newPassword);
    await user.save({ transaction });
    const revokedSessions = await tokenService.revokeAllSessions(userId, {
      reason: 'password_changed',
      exceptSessionId: sessionId,
      transaction,
    });
    return { revokedSessions };
  });
  if (outcome.error) throw outcome.error;
  return outcome;
}

/** Requires the current password; revokes every other session, keeps the calling one. */
async function changePassword(userId, sessionId, { currentPassword, newPassword }) {
  const outcome = await sequelize.transaction(async (transaction) => {
    const user = await User.scope('withPassword').findByPk(userId, { lock: transaction.LOCK.UPDATE, transaction });
    if (!user.passwordHash) {
      return { error: new AppError(409, 'No password is set. Use set-password instead.') };
    }
    if (!(await user.verifyPassword(currentPassword))) {
      return { error: new AppError(403, 'Current password is incorrect') };
    }
    if (await user.verifyPassword(newPassword)) {
      return { error: passwordError('body.newPassword', 'New password must be different from the current password') };
    }
    assertPasswordAllowed(newPassword, user.phone, 'body.newPassword');
    user.passwordHash = await User.hashPassword(newPassword);
    await user.save({ transaction });
    const revokedSessions = await tokenService.revokeAllSessions(userId, {
      reason: 'password_changed',
      exceptSessionId: sessionId,
      transaction,
    });
    return { revokedSessions };
  });
  if (outcome.error) throw outcome.error;
  return outcome;
}

/**
 * Sends a password-reset OTP. Same response for every number; only verified, active
 * customer or captain accounts receive a code. The purpose is separate from sign-in
 * OTPs, so a reset code cannot sign anyone in and a sign-in code cannot reset.
 */
async function requestPasswordReset(mobile) {
  const user = await findUserByMobile(mobile);
  const eligible = Boolean(
    user && RESETTABLE_ROLES.includes(user.role) && user.phoneVerifiedAt && !getSignInBlock(user),
  );
  return otpService.issueOtp({
    mobile,
    purpose: PASSWORD_RESET_PURPOSE,
    userId: eligible ? user.id : null,
    deliver: eligible,
  });
}

/** Verifies the reset OTP, sets the password and revokes every session. Issues no tokens. */
async function resetPassword({ mobile, otp, newPassword }) {
  assertPasswordAllowed(newPassword, mobile, 'body.newPassword');
  const outcome = await sequelize.transaction(async (transaction) => {
    const check = await otpService.checkOtp({ mobile, purpose: PASSWORD_RESET_PURPOSE, otp }, transaction);
    if (!check.ok) return { error: new AppError(401, INVALID_OTP) };
    await check.record.update({ consumedAt: new Date() }, { transaction });

    const user = await findUserByMobile(mobile, { transaction });
    const eligible = user && RESETTABLE_ROLES.includes(user.role) && user.phoneVerifiedAt && !getSignInBlock(user);
    if (!eligible) return { error: new AppError(401, INVALID_OTP) };

    user.passwordHash = await User.hashPassword(newPassword);
    await user.save({ transaction });
    const revokedSessions = await tokenService.revokeAllSessions(user.id, { reason: 'password_reset', transaction });
    return { revokedSessions };
  });
  if (outcome.error) throw outcome.error;
  return outcome;
}

module.exports = {
  requestOtp,
  verifyOtp,
  register,
  login,
  setPassword,
  changePassword,
  requestPasswordReset,
  resetPassword,
};
