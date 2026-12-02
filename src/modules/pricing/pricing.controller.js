const pricingService = require('./pricing.service');
const { success } = require('../../utils/response');

const id = (req) => req.validated.params.pricingId;

module.exports = {
  list: async (req, res) => success(res, { message: 'Pricing configurations', data: { pricing: await pricingService.listPricing(req.validated.query) } }),
  get: async (req, res) => success(res, { message: 'Pricing configuration', data: { pricing: await pricingService.getPricing(id(req)) } }),
  create: async (req, res) =>
    success(res, { status: 201, message: 'Pricing configuration created', data: { pricing: await pricingService.createPricing(req.user, req.validated.body) } }),
  update: async (req, res) =>
    success(res, { status: 201, message: 'New pricing version created', data: { pricing: await pricingService.updatePricing(req.user, id(req), req.validated.body) } }),
  activate: async (req, res) =>
    success(res, { message: 'Pricing configuration activated', data: { pricing: await pricingService.activatePricing(req.user, id(req)) } }),
  deactivate: async (req, res) =>
    success(res, { message: 'Pricing configuration deactivated', data: { pricing: await pricingService.deactivatePricing(req.user, id(req)) } }),
};
