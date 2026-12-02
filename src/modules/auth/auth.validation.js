const Joi = require('joi');
const { mobileSchema } = require('../../utils/mobile');

const mobile = mobileSchema.required();
const otp = Joi.string()
  .pattern(/^\d{6}$/)
  .required()
  .messages({ 'string.pattern.base': 'otp must be a 6-digit code' });
const fullName = Joi.string()
  .trim()
  .min(2)
  .max(100)
  .pattern(/^[\p{L}\p{M} .'-]+$/u)
  .messages({ 'string.pattern.base': 'fullName may contain only letters, spaces and . \' -' });
const email = Joi.string().trim().lowercase().max(254).email({ tlds: { allow: false } });
// Password policy for every new password: 8-72 characters (bcrypt's 72-byte limit),
// at least one letter and one digit, not a single repeated character.
// (Not containing the mobile number is checked in auth.service.)
const newPassword = Joi.string()
  .min(8)
  .max(72)
  .pattern(/\p{L}/u, 'letter')
  .pattern(/\d/, 'digit')
  .custom((value, helpers) => {
    if (Buffer.byteLength(value) > 72) return helpers.error('string.max');
    if (/^(.)\1+$/.test(value)) return helpers.error('password.repeated');
    return value;
  })
  .messages({
    'string.pattern.name': '{{#label}} must contain at least one {{#name}}',
    'password.repeated': '{{#label}} must not be a single repeated character',
  });
// Login does not reveal the password policy.
const anyPassword = Joi.string().min(1).max(200);

const customerRegister = Joi.object({ fullName: fullName.required(), mobile, email, password: newPassword });

const captainRegister = Joi.object({
  fullName: fullName.required(),
  mobile,
  email,
  password: newPassword,
  licenceNumber: Joi.string()
    .trim()
    .replace(/[\s-]/g, '')
    .uppercase()
    .pattern(/^[A-Z0-9]{5,20}$/)
    .messages({ 'string.pattern.base': 'licenceNumber must be 5-20 letters or digits' }),
  licenceExpiry: Joi.date().iso().greater('now'),
}).and('licenceNumber', 'licenceExpiry');

module.exports = {
  requestOtp: Joi.object({ mobile }),
  customerVerifyOtp: Joi.object({ mobile, otp, fullName, password: anyPassword }),
  captainVerifyOtp: Joi.object({ mobile, otp, password: anyPassword }),
  customerRegister,
  captainRegister,
  login: Joi.object({ mobile, password: anyPassword.required() }),
  refresh: Joi.object({
    refreshToken: Joi.string()
      .pattern(/^[A-Za-z0-9_-]{43}$/)
      .required()
      .messages({ 'string.pattern.base': 'refreshToken is malformed' }),
  }),
  sessionParams: Joi.object({ sessionId: Joi.string().guid({ version: 'uuidv4' }).required() }),
  setPassword: Joi.object({ newPassword: newPassword.required() }),
  changePassword: Joi.object({ currentPassword: anyPassword.required(), newPassword: newPassword.required() }),
  resetPassword: Joi.object({ mobile, otp, newPassword: newPassword.required() }),
};
