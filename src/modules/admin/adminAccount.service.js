const { User } = require('../../database/models');
const { normalizeMobile } = require('../../utils/mobile');
const authValidation = require('../auth/auth.validation');
const tokenService = require('../auth/token.service');

const ADMIN_MIN_PASSWORD = 12;

function checkPassword(password, mobile) {
  const { error } = authValidation.setPassword.validate({ newPassword: password });
  if (error) throw new Error(error.details[0].message.replace('newPassword', 'Password'));
  if (password.length < ADMIN_MIN_PASSWORD) throw new Error(`Admin passwords need at least ${ADMIN_MIN_PASSWORD} characters`);
  if (password.includes(mobile.slice(-10))) throw new Error('Password must not contain the mobile number');
}

/**
 * Bootstrap an admin (operator-only; used by scripts/admin.js, never exposed over HTTP).
 * The operator vouches for the mobile number, so it is marked verified.
 */
async function createAdmin({ fullName, mobile, password }) {
  const phone = normalizeMobile(mobile);
  if (!phone) throw new Error('Invalid Indian mobile number');
  if (!fullName || fullName.trim().length < 2) throw new Error('Full name is required');
  checkPassword(password, phone);
  if (await User.findOne({ where: { phone } })) throw new Error('An account with this mobile number already exists');
  const user = await User.create({
    fullName: fullName.trim(),
    phone,
    role: 'admin',
    passwordHash: await User.hashPassword(password),
    phoneVerifiedAt: new Date(),
  });
  return { id: user.id, mobile: user.phone };
}

/** Resets an admin's password and signs out all of their sessions. */
async function resetAdminPassword({ mobile, password }) {
  const phone = normalizeMobile(mobile);
  const user = phone && (await User.scope('withPassword').findOne({ where: { phone, role: 'admin' } }));
  if (!user) throw new Error('No admin account with this mobile number');
  checkPassword(password, phone);
  user.passwordHash = await User.hashPassword(password);
  await user.save();
  const revokedSessions = await tokenService.revokeAllSessions(user.id, { reason: 'password_reset' });
  return { id: user.id, revokedSessions };
}

module.exports = { createAdmin, resetAdminPassword, ADMIN_MIN_PASSWORD };
