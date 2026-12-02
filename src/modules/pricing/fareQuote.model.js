const { DataTypes } = require('sequelize');
const { VEHICLE_TYPES } = require('../vehicles/vehicleTypes');

module.exports = (sequelize) =>
  sequelize.define(
    'FareQuote',
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      customerId: { type: DataTypes.UUID, allowNull: false },
      vehicleType: { type: DataTypes.ENUM(...VEHICLE_TYPES), allowNull: false },
      pickupLocation: { type: DataTypes.GEOGRAPHY('POINT', 4326), allowNull: false },
      destinationLocation: { type: DataTypes.GEOGRAPHY('POINT', 4326), allowNull: false },
      pickupZoneId: { type: DataTypes.UUID },
      destinationZoneId: { type: DataTypes.UUID },
      hillRoute: { type: DataTypes.BOOLEAN, allowNull: false },
      routeDistanceMeters: { type: DataTypes.INTEGER, allowNull: false },
      routeDurationSeconds: { type: DataTypes.INTEGER, allowNull: false },
      routingProvider: { type: DataTypes.STRING(30), allowNull: false },
      pricingConfigId: { type: DataTypes.UUID, allowNull: false },
      pricingVersion: { type: DataTypes.INTEGER, allowNull: false },
      currency: { type: DataTypes.CHAR(3), allowNull: false },
      fareBreakdown: { type: DataTypes.JSONB, allowNull: false },
      totalFare: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
      expiresAt: { type: DataTypes.DATE, allowNull: false },
      consumedAt: { type: DataTypes.DATE },
    },
    { tableName: 'fare_quotes' },
  );
