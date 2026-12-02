const { DataTypes } = require('sequelize');
const { VERIFICATION_STATUSES } = require('../../utils/verification');

module.exports = (sequelize) =>
  sequelize.define(
    'CaptainProfile',
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      userId: { type: DataTypes.UUID, allowNull: false, unique: true },
      // Optional at sign-up, collected during onboarding; required before verification.
      licenceNumber: {
        type: DataTypes.STRING(20),
        unique: true,
        validate: { is: /^[A-Z0-9]{5,20}$/ },
        set(value) {
          this.setDataValue('licenceNumber', value ? value.replace(/[\s-]/g, '').toUpperCase() : null);
        },
      },
      licenceExpiry: { type: DataTypes.DATEONLY, validate: { isDate: true } },
      verificationStatus: {
        type: DataTypes.ENUM(...VERIFICATION_STATUSES),
        allowNull: false,
        defaultValue: 'pending',
        validate: { isIn: [VERIFICATION_STATUSES] },
      },
      verifiedAt: { type: DataTypes.DATE },
      verifiedBy: { type: DataTypes.UUID },
      rejectionReason: { type: DataTypes.STRING(500) },
      reviewedBy: { type: DataTypes.UUID },
      reviewedAt: { type: DataTypes.DATE },
      isOnline: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      currentLocation: { type: DataTypes.GEOGRAPHY('POINT', 4326) },
      locationUpdatedAt: { type: DataTypes.DATE },
      // Last moment the captain app was known to be connected (presence grace period).
      lastSeenAt: { type: DataTypes.DATE },
    },
    {
      tableName: 'captain_profiles',
      validate: {
        onlineRequiresVerified() {
          if (this.isOnline && this.verificationStatus !== 'verified') {
            throw new Error('Only verified captains can go online');
          }
        },
        licencePair() {
          if (Boolean(this.licenceNumber) !== Boolean(this.licenceExpiry)) {
            throw new Error('licenceNumber and licenceExpiry must be provided together');
          }
        },
        verifiedRequiresLicence() {
          if (this.verificationStatus === 'verified' && !this.licenceNumber) {
            throw new Error('A captain cannot be verified without a driving licence');
          }
        },
      },
    },
  );
