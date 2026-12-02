const { DataTypes } = require('sequelize');

const PRICING_AUDIT_ACTIONS = ['created', 'updated', 'activated', 'deactivated'];

module.exports = (sequelize) =>
  sequelize.define(
    'PricingAuditEvent',
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      pricingConfigId: { type: DataTypes.UUID, allowNull: false },
      action: { type: DataTypes.ENUM(...PRICING_AUDIT_ACTIONS), allowNull: false },
      actorUserId: { type: DataTypes.UUID },
      changes: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    },
    { tableName: 'pricing_audit_events', updatedAt: false },
  );
