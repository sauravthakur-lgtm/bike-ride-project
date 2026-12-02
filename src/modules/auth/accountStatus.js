const { AppError } = require('../../utils/appError');

/**
 * Returns an AppError when the account may not sign in or keep a session, else null.
 * Pending, under-review and rejected captains may sign in (onboarding and status);
 * approval is enforced separately by requireApprovedCaptain.
 */
function getSignInBlock(user) {
  if (!user || !user.isActive) return new AppError(403, 'This account has been disabled');
  if (user.role === 'captain') {
    const status = user.captainProfile?.verificationStatus;
    if (!status) return new AppError(403, 'Captain profile not found');
    if (status === 'suspended') return new AppError(403, 'Captain account is suspended');
  }
  return null;
}

module.exports = { getSignInBlock };
