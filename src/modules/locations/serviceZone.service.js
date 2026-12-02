const { QueryTypes, UniqueConstraintError, DatabaseError } = require('sequelize');
const { sequelize, ServiceZone } = require('../../database/models');
const { AppError } = require('../../utils/appError');

/**
 * Coarse sanity bounds for Himachal Pradesh (state extent is roughly 30.38-33.21 N,
 * 75.77-79.07 E; a small margin is added). Zones must lie inside this box. The box is
 * NOT the serviceable area: only admin-drawn, active zones are.
 */
const HIMACHAL_BOUNDS = Object.freeze({ minLongitude: 75.5, minLatitude: 30.3, maxLongitude: 79.1, maxLatitude: 33.3 });

const pointSql = 'ST_SetSRID(ST_MakePoint(:longitude, :latitude), 4326)::geography';

/** The active zone covering the point ({ id, hillPricing }), or null. Oldest zone wins on overlap. */
async function findActiveZone({ latitude, longitude }, transaction) {
  const [row] = await sequelize.query(
    `SELECT id, hill_pricing FROM service_zones WHERE is_active AND ST_Covers(boundary, ${pointSql}) ORDER BY created_at LIMIT 1`,
    { replacements: { latitude, longitude }, type: QueryTypes.SELECT, transaction },
  );
  return row ? { id: row.id, hillPricing: row.hill_pricing } : null;
}

/** Id of an active zone covering the point, or null. */
async function findActiveZoneId(point, transaction) {
  return (await findActiveZone(point, transaction))?.id ?? null;
}

function toZoneView(zone) {
  const { crs, ...boundary } = zone.boundary ?? {};
  return {
    id: zone.id,
    name: zone.name,
    isActive: zone.isActive,
    hillPricing: zone.hillPricing,
    boundary,
    createdAt: zone.createdAt,
    updatedAt: zone.updatedAt,
  };
}

async function listZones() {
  return (await ServiceZone.findAll({ order: [['name', 'ASC']] })).map(toZoneView);
}

/** boundary: GeoJSON Polygon or MultiPolygon (longitude, latitude). Stored as MultiPolygon. */
async function createZone(adminId, { name, boundary, isActive, hillPricing = false }) {
  const geojson = JSON.stringify(boundary);
  let check;
  try {
    [check] = await sequelize.query(
      `SELECT ST_IsValid(g) AS valid, ST_IsValidReason(g) AS reason,
              ST_CoveredBy(g, ST_MakeEnvelope(:minLongitude, :minLatitude, :maxLongitude, :maxLatitude, 4326)) AS inside
         FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON(:geojson), 4326) AS g) s`,
      { replacements: { geojson, ...HIMACHAL_BOUNDS }, type: QueryTypes.SELECT },
    );
  } catch (err) {
    if (err instanceof DatabaseError) {
      throw new AppError(422, 'Validation failed', [{ field: 'body.boundary', message: 'boundary is not valid GeoJSON geometry' }]);
    }
    throw err;
  }
  if (!check.valid) {
    throw new AppError(422, 'Validation failed', [{ field: 'body.boundary', message: `boundary is not a valid polygon: ${check.reason}` }]);
  }
  if (!check.inside) {
    throw new AppError(422, 'Validation failed', [{ field: 'body.boundary', message: 'boundary must lie within Himachal Pradesh' }]);
  }

  try {
    const [[row]] = await sequelize.query(
      `INSERT INTO service_zones (name, boundary, is_active, hill_pricing, created_by)
       VALUES (:name, ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(:geojson), 4326))::geography, :isActive, :hillPricing, :adminId)
       RETURNING id`,
      { replacements: { name, geojson, isActive, hillPricing, adminId } },
    );
    return toZoneView(await ServiceZone.findByPk(row.id));
  } catch (err) {
    if (err instanceof UniqueConstraintError || err.parent?.constraint === 'service_zones_name_key') {
      throw new AppError(409, 'A service zone with this name already exists');
    }
    throw err;
  }
}

/** changes: { isActive?, hillPricing? } */
async function updateZone(zoneId, changes) {
  const zone = await ServiceZone.findByPk(zoneId);
  if (!zone) throw new AppError(404, 'Service zone not found');
  await zone.update(changes);
  return toZoneView(zone);
}

module.exports = { HIMACHAL_BOUNDS, findActiveZone, findActiveZoneId, listZones, createZone, updateZone, toZoneView };
