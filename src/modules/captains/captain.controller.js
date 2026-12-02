const availability = require('./captainAvailability.service');
const vehicleService = require('../vehicles/vehicle.service');
const { success } = require('../../utils/response');

async function goOnline(req, res) {
  const data = await availability.goOnline(req.user.id, req.validated.body);
  return success(res, { message: 'You are online', data: { availability: data } });
}

async function goOffline(req, res) {
  const data = await availability.goOffline(req.user.id);
  return success(res, { message: 'You are offline', data: { availability: data } });
}

async function getAvailability(req, res) {
  return success(res, { message: 'Availability', data: { availability: await availability.getAvailability(req.user.id) } });
}

async function registerVehicle(req, res) {
  const vehicle = await vehicleService.registerVehicle(req.user.captainProfile, req.validated.body);
  return success(res, { status: 201, message: 'Vehicle registered. It needs admin approval before use.', data: { vehicle } });
}

async function listVehicles(req, res) {
  return success(res, { message: 'Vehicles', data: { vehicles: await vehicleService.listOwnVehicles(req.user.captainProfile) } });
}

module.exports = { goOnline, goOffline, getAvailability, registerVehicle, listVehicles };
