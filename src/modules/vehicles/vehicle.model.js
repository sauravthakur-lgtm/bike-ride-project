const { DataTypes } = require('sequelize');
const { VERIFICATION_STATUSES } = require('../../utils/verification');
const { VEHICLE_TYPES } = require('./vehicleTypes');

module.exports = (sequelize) => {
  const Vehicle = sequelize.define(
    'Vehicle',
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      captainId: { type: DataTypes.UUID, allowNull: false },
      type: { type: DataTypes.ENUM(...VEHICLE_TYPES), allowNull: false, validate: { isIn: [VEHICLE_TYPES] } },
      registrationNumber: {
        type: DataTypes.STRING(11),
        allowNull: false,
        unique: true,
        validate: { is: /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/ },
        set(value) {
          // Normalise "hp 01 ab 1234" and "HP-01-AB-1234" so uniqueness is reliable.
          this.setDataValue('registrationNumber', value && value.replace(/[\s-]/g, '').toUpperCase());
        },
      },
      make: { type: DataTypes.STRING(50), allowNull: false, validate: { notEmpty: true } },
      model: { type: DataTypes.STRING(50), allowNull: false, validate: { notEmpty: true } },
      color: { type: DataTypes.STRING(30) },
      manufactureYear: { type: DataTypes.SMALLINT, validate: { min: 1990, max: 2100 } },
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
      insuranceExpiry: { type: DataTypes.DATEONLY },
      permitNumber: { type: DataTypes.STRING(50) },
      permitExpiry: { type: DataTypes.DATEONLY },
      isCommercialApproved: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    },
    {
      tableName: 'vehicles',
      validate: {
        commercialRequirements() {
          if (
            this.isCommercialApproved &&
            !(this.verificationStatus === 'verified' && this.insuranceExpiry && this.permitNumber && this.permitExpiry)
          ) {
            throw new Error('Commercial approval requires verification, insurance and a permit');
          }
        },
      },
    },
  );

  Vehicle.TYPES = VEHICLE_TYPES;
  return Vehicle;
};
