/** Allow-list of user fields safe to return to the account owner. */
function toSafeUser(user) {
  return {
    id: user.id,
    fullName: user.fullName,
    mobile: user.phone,
    email: user.email ?? null,
    role: user.role,
    isActive: user.isActive,
    mobileVerified: Boolean(user.phoneVerifiedAt),
    mobileVerifiedAt: user.phoneVerifiedAt ?? null,
    lastLoginAt: user.lastLoginAt ?? null,
    createdAt: user.createdAt,
  };
}

module.exports = { toSafeUser };
