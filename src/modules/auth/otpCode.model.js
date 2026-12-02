const { DataTypes } = require('sequelize');

const OTP_PURPOSES = ['customer_auth', 'captain_auth', 'password_reset'];

module.exports = (sequelize) => {
  const OtpCode = sequelize.define(
    'OtpCode',
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      userId: { type: DataTypes.UUID },
      mobile: { type: DataTypes.STRING(13), allowNull: false, validate: { is: /^\+91[6-9]\d{9}$/ } },
      purpose: { type: DataTypes.ENUM(...OTP_PURPOSES), allowNull: false, validate: { isIn: [OTP_PURPOSES] } },
      otpHash: { type: DataTypes.CHAR(64), allowNull: false, validate: { is: /^[0-9a-f]{64}$/ } },
      expiresAt: { type: DataTypes.DATE, allowNull: false },
      consumedAt: { type: DataTypes.DATE },
      invalidatedAt: { type: DataTypes.DATE },
      attempts: { type: DataTypes.SMALLINT, allowNull: false, defaultValue: 0, validate: { min: 0 } },
    },
    { tableName: 'otp_codes' },
  );

  OtpCode.PURPOSES = OTP_PURPOSES;
  return OtpCode;
};
