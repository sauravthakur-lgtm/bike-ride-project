/** Allow-list of captain profile fields safe to return to the captain. */
function toSafeCaptainProfile(profile) {
  if (!profile) return null;
  return {
    id: profile.id,
    verificationStatus: profile.verificationStatus,
    licenceNumber: profile.licenceNumber ?? null,
    licenceExpiry: profile.licenceExpiry ?? null,
    isOnline: profile.isOnline,
    verifiedAt: profile.verifiedAt ?? null,
    reviewedAt: profile.reviewedAt ?? null,
    createdAt: profile.createdAt,
  };
}

function toApproval(profile) {
  return {
    status: profile?.verificationStatus ?? null,
    isApproved: profile?.verificationStatus === 'verified',
    rejectionReason: profile?.rejectionReason ?? null,
  };
}

/** Captain application as seen by an admin (no password, OTP or session data). */
function toAdminCaptainView(profile, vehicles) {
  const user = profile.user;
  const view = {
    ...toSafeCaptainProfile(profile),
    rejectionReason: profile.rejectionReason ?? null,
    reviewedBy: profile.reviewedBy ?? null,
    lastSeenAt: profile.lastSeenAt ?? null,
    user: user
      ? {
          id: user.id,
          fullName: user.fullName,
          mobile: user.phone,
          mobileVerified: Boolean(user.phoneVerifiedAt),
          isActive: user.isActive,
          createdAt: user.createdAt,
        }
      : null,
  };
  if (vehicles) view.vehicles = vehicles;
  return view;
}

module.exports = { toSafeCaptainProfile, toApproval, toAdminCaptainView };
