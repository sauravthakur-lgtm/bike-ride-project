const { sequelize, User, CaptainProfile, Vehicle } = require('../../database/models');
const { AppError } = require('../../utils/appError');
const tokenService = require('../auth/token.service');
const { toAdminCaptainView } = require('../captains/captainProfile.serializer');
const { toVehicleView } = require('../vehicles/vehicle.serializer');

const today = () => new Date().toISOString().slice(0, 10);
const userAttributes = ['id', 'fullName', 'phone', 'isActive', 'phoneVerifiedAt', 'createdAt'];

async function listCaptains({ status, limit, offset }) {
  const profiles = await CaptainProfile.findAll({
    where: status === 'all' ? {} : { verificationStatus: status },
    include: [{ association: 'user', attributes: userAttributes }],
    order: [['createdAt', 'ASC']],
    limit,
    offset,
  });
  return profiles.map((p) => toAdminCaptainView(p));
}

async function getCaptain(captainId) {
  const profile = await CaptainProfile.findByPk(captainId, {
    include: [{ association: 'user', attributes: userAttributes }, { association: 'vehicles' }],
  });
  if (!profile) throw new AppError(404, 'Captain not found');
  return toAdminCaptainView(profile, profile.vehicles.map(toVehicleView));
}

/** Locks the profile, runs `review`, and returns the updated admin view. */
async function reviewCaptain(captainId, review) {
  await sequelize.transaction(async (transaction) => {
    const profile = await CaptainProfile.findByPk(captainId, { lock: transaction.LOCK.UPDATE, transaction });
    if (!profile) throw new AppError(404, 'Captain not found');
    const user = await User.findByPk(profile.userId, { transaction });
    await review(profile, user, transaction, new Date());
  });
  return getCaptain(captainId);
}

/** Approve (also reinstates a rejected or suspended captain). */
function approveCaptain(admin, captainId) {
  return reviewCaptain(captainId, async (profile, user, transaction, now) => {
    if (profile.verificationStatus === 'verified') throw new AppError(409, 'Captain is already approved');
    if (!user.isActive) throw new AppError(409, 'The captain account is disabled');
    if (!user.phoneVerifiedAt) throw new AppError(409, 'The captain has not verified their mobile number');
    if (!profile.licenceNumber) throw new AppError(422, 'No driving licence details on file');
    if (profile.licenceExpiry < today()) throw new AppError(422, 'The driving licence has expired');
    await profile.update(
      { verificationStatus: 'verified', verifiedAt: now, verifiedBy: admin.id, reviewedAt: now, reviewedBy: admin.id, rejectionReason: null },
      { transaction },
    );
  });
}

function rejectCaptain(admin, captainId, reason) {
  return reviewCaptain(captainId, async (profile, user, transaction, now) => {
    if (!['pending', 'under_review'].includes(profile.verificationStatus)) {
      throw new AppError(409, `Cannot reject a captain who is ${profile.verificationStatus}`);
    }
    await profile.update(
      { verificationStatus: 'rejected', rejectionReason: reason, reviewedAt: now, reviewedBy: admin.id, verifiedAt: null, verifiedBy: null, isOnline: false },
      { transaction },
    );
  });
}

/** Suspends an approved captain: goes offline and every session is signed out immediately. */
function suspendCaptain(admin, captainId, reason) {
  return reviewCaptain(captainId, async (profile, user, transaction, now) => {
    if (profile.verificationStatus !== 'verified') {
      throw new AppError(409, `Cannot suspend a captain who is ${profile.verificationStatus}`);
    }
    await profile.update(
      { verificationStatus: 'suspended', isOnline: false, rejectionReason: reason, reviewedAt: now, reviewedBy: admin.id },
      { transaction },
    );
    await tokenService.revokeAllSessions(user.id, { reason: 'account_disabled', transaction });
  });
}

async function listVehicles({ status, limit, offset }) {
  const vehicles = await Vehicle.findAll({
    where: status === 'all' ? {} : { verificationStatus: status },
    order: [['createdAt', 'ASC']],
    limit,
    offset,
  });
  return vehicles.map((v) => ({ ...toVehicleView(v), captainId: v.captainId }));
}

async function reviewVehicle(vehicleId, review) {
  const vehicle = await sequelize.transaction(async (transaction) => {
    const v = await Vehicle.findByPk(vehicleId, { lock: transaction.LOCK.UPDATE, transaction });
    if (!v) throw new AppError(404, 'Vehicle not found');
    await review(v, transaction, new Date());
    return v;
  });
  return { ...toVehicleView(vehicle), captainId: vehicle.captainId };
}

/**
 * Approve after checking the vehicle's documents. Passenger rides additionally need
 * commercialApproved with permit details; insurance expiry is always recorded.
 */
function approveVehicle(admin, vehicleId, { insuranceExpiry, commercialApproved, permitNumber, permitExpiry }) {
  const day = (d) => (d ? d.toISOString().slice(0, 10) : null);
  return reviewVehicle(vehicleId, async (vehicle, transaction, now) => {
    await vehicle.update(
      {
        verificationStatus: 'verified',
        verifiedAt: now,
        verifiedBy: admin.id,
        reviewedAt: now,
        reviewedBy: admin.id,
        rejectionReason: null,
        insuranceExpiry: day(insuranceExpiry),
        isCommercialApproved: commercialApproved,
        permitNumber: permitNumber ?? null,
        permitExpiry: day(permitExpiry),
      },
      { transaction },
    );
  });
}

function rejectVehicle(admin, vehicleId, reason) {
  return reviewVehicle(vehicleId, async (vehicle, transaction, now) => {
    await vehicle.update(
      {
        verificationStatus: 'rejected',
        rejectionReason: reason,
        isCommercialApproved: false,
        verifiedAt: null,
        verifiedBy: null,
        reviewedAt: now,
        reviewedBy: admin.id,
      },
      { transaction },
    );
  });
}

module.exports = {
  listCaptains,
  getCaptain,
  approveCaptain,
  rejectCaptain,
  suspendCaptain,
  listVehicles,
  approveVehicle,
  rejectVehicle,
};
