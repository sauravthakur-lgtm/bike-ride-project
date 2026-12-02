const { DataTypes } = require('sequelize');
const { VEHICLE_TYPES } = require('../vehicles/vehicleTypes');

module.exports = (sequelize) =>
  sequelize.define(
    'PricingConfig',
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      vehicleType: { type: DataTypes.ENUM(...VEHICLE_TYPES), allowNull: false },
      serviceZoneId: { type: DataTypes.UUID },
      version: { type: DataTypes.INTEGER, allowNull: false },
      currency: { type: DataTypes.CHAR(3), allowNull: false, defaultValue: 'INR' },
      // DECIMAL columns are read back as strings; convert with utils/money.
      baseFare: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
      perKmRate: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
      perMinuteRate: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
      minimumFare: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
      hillMultiplier: { type: DataTypes.DECIMAL(3, 2), allowNull: false, defaultValue: '1.00' },
      waitingChargePerMinute: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: '0.00' },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      replacesId: { type: DataTypes.UUID },
      activatedAt: { type: DataTypes.DATE },
      deactivatedAt: { type: DataTypes.DATE },
      createdBy: { type: DataTypes.UUID },
      updatedBy: { type: DataTypes.UUID },
    },
    { tableName: 'pricing_configs' },
  );
