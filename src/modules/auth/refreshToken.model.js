const { DataTypes } = require('sequelize');

const REVOKE_REASONS = [
  'rotated',
  'logout',
  'logout_all',
  'session_revoked',
  'reuse_detected',
  'expired',
  'account_disabled',
  'password_changed',
  'password_reset',
];

module.exports = (sequelize) => {
  const RefreshToken = sequelize.define(
    'RefreshToken',
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      userId: { type: DataTypes.UUID, allowNull: false },
      // Session id shared by every token produced by rotation from one sign-in.
      familyId: { type: DataTypes.UUID, allowNull: false },
      tokenHash: { type: DataTypes.CHAR(64), allowNull: false, unique: true, validate: { is: /^[0-9a-f]{64}$/ } },
      expiresAt: { type: DataTypes.DATE, allowNull: false },
      revokedAt: { type: DataTypes.DATE },
      revokedReason: { type: DataTypes.ENUM(...REVOKE_REASONS), validate: { isIn: [REVOKE_REASONS] } },
      replacedById: { type: DataTypes.UUID },
      lastUsedAt: { type: DataTypes.DATE },
      userAgent: { type: DataTypes.STRING(255) },
      ipAddress: { type: DataTypes.INET },
    },
    { tableName: 'refresh_tokens' },
  );

  RefreshToken.REVOKE_REASONS = REVOKE_REASONS;
  return RefreshToken;
};
