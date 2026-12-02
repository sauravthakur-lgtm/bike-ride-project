const { Op, UniqueConstraintError } = require('sequelize');
const { sequelize, PricingConfig, PricingAuditEvent, ServiceZone } = require('../../database/models');
const { AppError } = require('../../utils/appError');
const { toMinor, formatMinor } = require('../../utils/money');

const RATE_FIELDS = ['baseFare', 'perKmRate', 'perMinuteRate', 'minimumFare', 'hillMultiplier', 'waitingChargePerMinute'];
const money = (v) => formatMinor(toMinor(v));

function toPricingView(config) {
  return {
    id: config.id,
    vehicleType: config.vehicleType,
    serviceZoneId: config.serviceZoneId ?? null,
    scope: config.serviceZoneId ? 'zone' : 'global',
    version: config.version,
    currency: config.currency,
    ...Object.fromEntries(RATE_FIELDS.map((f) => [f, money(config[f])])),
    isActive: config.isActive,
    replacesId: config.replacesId ?? null,
    activatedAt: config.activatedAt ?? null,
    deactivatedAt: config.deactivatedAt ?? null,
    createdBy: config.createdBy ?? null,
    updatedBy: config.updatedBy ?? null,
    createdAt: config.createdAt,
    updatedAt: config.updatedAt,
  };
}

/** Rates used by the fare calculator. */
const ratesOf = (config) => Object.fromEntries(RATE_FIELDS.map((f) => [f, config[f]]));

const audit = (config, action, actorUserId, changes, transaction) =>
  PricingAuditEvent.create({ pricingConfigId: config.id, action, actorUserId, changes }, { transaction });

/** Serialises changes to one vehicle type + scope (version numbers, activation). */
async function lockScope(vehicleType, serviceZoneId, transaction) {
  await sequelize.query('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))', {
    replacements: { key: `pricing:${vehicleType}:${serviceZoneId ?? 'global'}` },
    transaction,
  });
}

async function nextVersion(vehicleType, serviceZoneId, transaction) {
  const max = await PricingConfig.max('version', { where: { vehicleType, serviceZoneId: serviceZoneId ?? null }, transaction });
  return (max ?? 0) + 1;
}

async function activateInTransaction(admin, config, transaction) {
  const now = new Date();
  const current = await PricingConfig.findOne({
    where: { vehicleType: config.vehicleType, serviceZoneId: config.serviceZoneId ?? null, isActive: true, id: { [Op.ne]: config.id } },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (current) {
    await current.update({ isActive: false, deactivatedAt: now, updatedBy: admin.id }, { transaction });
    await audit(current, 'deactivated', admin.id, { replacedBy: config.id }, transaction);
  }
  await config.update({ isActive: true, activatedAt: now, deactivatedAt: null, updatedBy: admin.id }, { transaction });
  await audit(config, 'activated', admin.id, current ? { replaced: current.id } : {}, transaction);
}

function conflictOnUnique(err) {
  if (err instanceof UniqueConstraintError) {
    return new AppError(409, 'Another pricing configuration for this vehicle type and area changed at the same time; try again');
  }
  return err;
}

async function listPricing({ vehicleType, serviceZoneId, active }) {
  const where = {};
  if (vehicleType) where.vehicleType = vehicleType;
  if (serviceZoneId !== undefined) where.serviceZoneId = serviceZoneId === 'global' ? null : serviceZoneId;
  if (active !== undefined) where.isActive = active;
  const configs = await PricingConfig.findAll({ where, order: [['vehicleType', 'ASC'], ['serviceZoneId', 'ASC'], ['version', 'DESC']] });
  return configs.map(toPricingView);
}

async function getPricing(id) {
  const config = await PricingConfig.findByPk(id, {
    include: [{ association: 'auditEvents' }],
    order: [[{ model: PricingAuditEvent, as: 'auditEvents' }, 'createdAt', 'ASC']],
  });
  if (!config) throw new AppError(404, 'Pricing configuration not found');
  return {
    ...toPricingView(config),
    audit: config.auditEvents.map((e) => ({ action: e.action, actorUserId: e.actorUserId, changes: e.changes, at: e.createdAt })),
  };
}

/** New configuration (inactive unless `activate`). */
async function createPricing(admin, { activate, serviceZoneId = null, ...values }) {
  try {
    const id = await sequelize.transaction(async (transaction) => {
      if (serviceZoneId && !(await ServiceZone.findByPk(serviceZoneId, { transaction }))) {
        throw new AppError(404, 'Service zone not found');
      }
      await lockScope(values.vehicleType, serviceZoneId, transaction);
      const config = await PricingConfig.create(
        { ...values, serviceZoneId, version: await nextVersion(values.vehicleType, serviceZoneId, transaction), createdBy: admin.id, updatedBy: admin.id },
        { transaction },
      );
      await audit(config, 'created', admin.id, { values: Object.fromEntries(RATE_FIELDS.map((f) => [f, money(values[f] ?? config[f])])) }, transaction);
      if (activate) await activateInTransaction(admin, config, transaction);
      return config.id;
    });
    return getPricing(id);
  } catch (err) {
    throw conflictOnUnique(err);
  }
}

/**
 * Values are never edited in place: an update creates the next version with the changes.
 * If the source was active, the new version replaces it immediately; otherwise it is an inactive draft.
 */
async function updatePricing(admin, id, changes) {
  try {
    const newId = await sequelize.transaction(async (transaction) => {
      const source = await PricingConfig.findByPk(id, { transaction });
      if (!source) throw new AppError(404, 'Pricing configuration not found');
      await lockScope(source.vehicleType, source.serviceZoneId, transaction);
      await source.reload({ transaction, lock: transaction.LOCK.UPDATE });
      const values = { ...ratesOf(source), ...changes };
      const config = await PricingConfig.create(
        {
          vehicleType: source.vehicleType,
          serviceZoneId: source.serviceZoneId,
          currency: source.currency,
          ...values,
          version: await nextVersion(source.vehicleType, source.serviceZoneId, transaction),
          replacesId: source.id,
          createdBy: admin.id,
          updatedBy: admin.id,
        },
        { transaction },
      );
      const diff = Object.fromEntries(
        Object.keys(changes).map((f) => [f, { from: money(source[f]), to: money(changes[f]) }]),
      );
      await audit(config, 'updated', admin.id, { from: source.id, fromVersion: source.version, changes: diff }, transaction);
      if (source.isActive) await activateInTransaction(admin, config, transaction);
      return config.id;
    });
    return getPricing(newId);
  } catch (err) {
    throw conflictOnUnique(err);
  }
}

async function activatePricing(admin, id) {
  try {
    await sequelize.transaction(async (transaction) => {
      const config = await PricingConfig.findByPk(id, { transaction });
      if (!config) throw new AppError(404, 'Pricing configuration not found');
      await lockScope(config.vehicleType, config.serviceZoneId, transaction);
      await config.reload({ transaction, lock: transaction.LOCK.UPDATE });
      if (config.isActive) throw new AppError(409, 'This pricing configuration is already active');
      await activateInTransaction(admin, config, transaction);
    });
    return getPricing(id);
  } catch (err) {
    throw conflictOnUnique(err);
  }
}

async function deactivatePricing(admin, id) {
  await sequelize.transaction(async (transaction) => {
    const config = await PricingConfig.findByPk(id, { lock: transaction.LOCK.UPDATE, transaction });
    if (!config) throw new AppError(404, 'Pricing configuration not found');
    if (!config.isActive) throw new AppError(409, 'This pricing configuration is not active');
    await config.update({ isActive: false, deactivatedAt: new Date(), updatedBy: admin.id }, { transaction });
    await audit(config, 'deactivated', admin.id, {}, transaction);
  });
  return getPricing(id);
}

/** Active pricing for a vehicle type: the pickup zone's own configuration, else the global one. */
async function resolveActivePricing(vehicleType, zoneId, transaction) {
  const candidates = await PricingConfig.findAll({
    where: { vehicleType, isActive: true, serviceZoneId: zoneId ? { [Op.or]: [zoneId, null] } : null },
    transaction,
  });
  return candidates.find((c) => c.serviceZoneId === zoneId) ?? candidates.find((c) => !c.serviceZoneId) ?? null;
}

module.exports = {
  RATE_FIELDS,
  toPricingView,
  ratesOf,
  listPricing,
  getPricing,
  createPricing,
  updatePricing,
  activatePricing,
  deactivatePricing,
  resolveActivePricing,
};
