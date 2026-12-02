const { DataTypes } = require('sequelize');
const { RIDE_STATUSES, RIDE_ACTORS } = require('./rideStatus');

module.exports = (sequelize) =>
  sequelize.define(
    'RideStatusEvent',
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      rideId: { type: DataTypes.UUID, allowNull: false },
      fromStatus: { type: DataTypes.ENUM(...RIDE_STATUSES) },
      toStatus: { type: DataTypes.ENUM(...RIDE_STATUSES), allowNull: false },
      actorRole: { type: DataTypes.ENUM(...RIDE_ACTORS), allowNull: false },
      actorUserId: { type: DataTypes.UUID },
      reason: { type: DataTypes.STRING(300) },
    },
    { tableName: 'ride_status_events', updatedAt: false },
  );
