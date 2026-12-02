const adminService = require('./admin.service');
const zoneService = require('../locations/serviceZone.service');
const rideService = require('../rides/ride.service');
const { success } = require('../../utils/response');

const reason = (req) => req.validated.body.reason;

module.exports = {
  listCaptains: async (req, res) =>
    success(res, { message: 'Captain applications', data: { captains: await adminService.listCaptains(req.validated.query) } }),
  getCaptain: async (req, res) =>
    success(res, { message: 'Captain', data: { captain: await adminService.getCaptain(req.validated.params.captainId) } }),
  approveCaptain: async (req, res) =>
    success(res, { message: 'Captain approved', data: { captain: await adminService.approveCaptain(req.user, req.validated.params.captainId) } }),
  rejectCaptain: async (req, res) =>
    success(res, { message: 'Captain rejected', data: { captain: await adminService.rejectCaptain(req.user, req.validated.params.captainId, reason(req)) } }),
  suspendCaptain: async (req, res) =>
    success(res, { message: 'Captain suspended', data: { captain: await adminService.suspendCaptain(req.user, req.validated.params.captainId, reason(req)) } }),

  listVehicles: async (req, res) =>
    success(res, { message: 'Vehicles', data: { vehicles: await adminService.listVehicles(req.validated.query) } }),
  approveVehicle: async (req, res) =>
    success(res, {
      message: 'Vehicle approved',
      data: { vehicle: await adminService.approveVehicle(req.user, req.validated.params.vehicleId, req.validated.body) },
    }),
  rejectVehicle: async (req, res) =>
    success(res, { message: 'Vehicle rejected', data: { vehicle: await adminService.rejectVehicle(req.user, req.validated.params.vehicleId, reason(req)) } }),

  listZones: async (req, res) => success(res, { message: 'Service zones', data: { zones: await zoneService.listZones() } }),
  createZone: async (req, res) =>
    success(res, { status: 201, message: 'Service zone created', data: { zone: await zoneService.createZone(req.user.id, req.validated.body) } }),
  updateZone: async (req, res) =>
    success(res, {
      message: 'Service zone updated',
      data: { zone: await zoneService.updateZone(req.validated.params.zoneId, req.validated.body) },
    }),

  listRides: async (req, res) =>
    success(res, { message: 'Rides', data: { rides: await rideService.listRidesForAdmin(req.validated.query) } }),
};
