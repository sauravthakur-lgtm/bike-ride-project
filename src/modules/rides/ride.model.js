const { DataTypes } = require('sequelize');
const { RIDE_STATUSES, RIDE_ACTORS } = require('./rideStatus');
const { VEHICLE_TYPES } = require('../vehicles/vehicleTypes');

module.exports = (sequelize) =>
  sequelize.define(
    'Ride',
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      reference: { type: DataTypes.STRING(12), allowNull: false, unique: true, validate: { is: /^PR-[A-Z2-9]{8}$/ } },
      customerId: { type: DataTypes.UUID, allowNull: false },
      captainId: { type: DataTypes.UUID },
      vehicleId: { type: DataTypes.UUID },
      vehicleType: { type: DataTypes.ENUM(...VEHICLE_TYPES), allowNull: false },
      status: { type: DataTypes.ENUM(...RIDE_STATUSES), allowNull: false },
      pickupLocation: { type: DataTypes.GEOGRAPHY('POINT', 4326), allowNull: false },
      pickupAddress: { type: DataTypes.STRING(300), allowNull: false },
      destinationLocation: { type: DataTypes.GEOGRAPHY('POINT', 4326), allowNull: false },
      destinationAddress: { type: DataTypes.STRING(300), allowNull: false },
      pickupZoneId: { type: DataTypes.UUID },
      requestedAt: { type: DataTypes.DATE, allowNull: false },
      acceptedAt: { type: DataTypes.DATE },
      arrivingAt: { type: DataTypes.DATE },
      startedAt: { type: DataTypes.DATE },
      completedAt: { type: DataTypes.DATE },
      cancelledAt: { type: DataTypes.DATE },
      cancelledBy: { type: DataTypes.ENUM(...RIDE_ACTORS) },
      cancelledByUserId: { type: DataTypes.UUID },
      cancellationReason: { type: DataTypes.STRING(300) },
      // Fare snapshot from the consumed quote (immutable in the database once set).
      fareQuoteId: { type: DataTypes.UUID },
      pricingConfigId: { type: DataTypes.UUID },
      pricingVersion: { type: DataTypes.INTEGER },
      currency: { type: DataTypes.CHAR(3) },
      routeDistanceMeters: { type: DataTypes.INTEGER },
      routeDurationSeconds: { type: DataTypes.INTEGER },
      hillRoute: { type: DataTypes.BOOLEAN },
      fareBreakdown: { type: DataTypes.JSONB },
      estimatedFare: { type: DataTypes.DECIMAL(10, 2) },
      finalFare: { type: DataTypes.DECIMAL(10, 2) },
      fareFinalizedAt: { type: DataTypes.DATE },
      fareFinalizationBasis: { type: DataTypes.STRING(20) },
    },
    { tableName: 'rides' },
  );
