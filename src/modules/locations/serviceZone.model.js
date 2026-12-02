const { DataTypes } = require('sequelize');

module.exports = (sequelize) =>
  sequelize.define(
    'ServiceZone',
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      name: { type: DataTypes.STRING(100), allowNull: false, unique: true, validate: { len: [2, 100] } },
      boundary: { type: DataTypes.GEOGRAPHY('MULTIPOLYGON', 4326), allowNull: false },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      // Admin-set: routes starting or ending here use the hill multiplier.
      hillPricing: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      createdBy: { type: DataTypes.UUID },
    },
    { tableName: 'service_zones' },
  );
