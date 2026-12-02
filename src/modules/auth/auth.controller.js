const authService = require('./auth.service');
const tokenService = require('./token.service');
const { success } = require('../../utils/response');
const { AppError } = require('../../utils/appError');
const { toSafeUser } = require('../users/user.serializer');
const { toSafeCaptainProfile, toApproval } = require('../captains/captainProfile.serializer');

const requestMeta = (req) => ({
  userAgent: req.get('user-agent')?.slice(0, 255) ?? null,
  ipAddress: req.ip ?? null,
});

function accountData(user, captainProfile = user.captainProfile) {
  const data = { user: toSafeUser(user) };
  if (user.role === 'captain') {
    data.captainProfile = toSafeCaptainProfile(captainProfile);
    data.approval = toApproval(captainProfile);
  }
  return data;
}

const requestOtp = (role) => async (req, res) => {
  const data = await authService.requestOtp(role, req.validated.body.mobile);
  const message =
    data.delivery === 'development'
      ? 'Development mode: no SMS was sent. If this number can sign in, the OTP is in data.devOtp.'
      : 'If this mobile number can sign in, an OTP has been sent.';
  return success(res, { message, data });
};

const verifyOtp = (role) => async (req, res) => {
  const { user, tokens, isNewUser } = await authService.verifyOtp(role, req.validated.body, requestMeta(req));
  const data = { ...accountData(user), tokens };
  if (role === 'customer') data.isNewUser = isNewUser;
  return success(res, { status: isNewUser ? 201 : 200, message: isNewUser ? 'Account created' : 'Signed in', data });
};

const register = (role) => async (req, res) => {
  const { user, captainProfile } = await authService.register(role, { ...req.validated.body });
  return success(res, {
    status: 201,
    message: 'Registered. Verify your mobile number with an OTP to sign in.',
    data: { ...accountData(user, captainProfile), nextStep: 'verify_mobile' },
  });
};

const login = (role) => async (req, res) => {
  const { user, tokens } = await authService.login(role, req.validated.body, requestMeta(req));
  return success(res, { message: 'Signed in', data: { ...accountData(user), tokens } });
};

const me = (req, res) => success(res, { message: 'Profile loaded', data: accountData(req.user) });

async function refresh(req, res) {
  const { tokens } = await tokenService.rotateRefreshToken(req.validated.body.refreshToken, requestMeta(req));
  return success(res, { message: 'Tokens refreshed', data: { tokens } });
}

async function logout(req, res) {
  await tokenService.revokeSession(req.auth.userId, req.auth.sessionId, 'logout');
  return success(res, { message: 'Signed out' });
}

async function logoutAll(req, res) {
  const revokedSessions = await tokenService.revokeAllSessions(req.auth.userId);
  return success(res, { message: 'Signed out of all sessions', data: { revokedSessions } });
}

async function listSessions(req, res) {
  const sessions = await tokenService.listSessions(req.auth.userId, req.auth.sessionId);
  return success(res, { message: 'Active sessions', data: { sessions } });
}

async function revokeSession(req, res) {
  const count = await tokenService.revokeSession(req.auth.userId, req.validated.params.sessionId, 'session_revoked');
  if (!count) throw new AppError(404, 'Session not found');
  return success(res, { message: 'Session revoked' });
}

async function setPassword(req, res) {
  const { revokedSessions } = await authService.setPassword(req.auth.userId, req.auth.sessionId, req.validated.body.newPassword);
  return success(res, { message: 'Password set', data: { revokedOtherSessions: revokedSessions } });
}

async function changePassword(req, res) {
  const { revokedSessions } = await authService.changePassword(req.auth.userId, req.auth.sessionId, req.validated.body);
  return success(res, { message: 'Password changed', data: { revokedOtherSessions: revokedSessions } });
}

async function requestPasswordReset(req, res) {
  const data = await authService.requestPasswordReset(req.validated.body.mobile);
  const message =
    data.delivery === 'development'
      ? 'Development mode: no SMS was sent. If this number has an account, the reset OTP is in data.devOtp.'
      : 'If this mobile number has an account, a password reset OTP has been sent.';
  return success(res, { message, data });
}

async function resetPassword(req, res) {
  const { revokedSessions } = await authService.resetPassword(req.validated.body);
  return success(res, {
    message: 'Password reset. Sign in with your new password.',
    data: { revokedSessions },
  });
}

module.exports = {
  requestOtp,
  verifyOtp,
  register,
  login,
  me,
  refresh,
  logout,
  logoutAll,
  listSessions,
  revokeSession,
  setPassword,
  changePassword,
  requestPasswordReset,
  resetPassword,
};
