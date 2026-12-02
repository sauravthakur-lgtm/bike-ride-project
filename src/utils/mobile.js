const Joi = require('joi');

/** Returns "+91XXXXXXXXXX" for common Indian mobile formats, or null. */
function normalizeMobile(input) {
  if (typeof input !== 'string') return null;
  let digits = input.replace(/[\s().-]/g, '');
  if (digits.startsWith('+91')) digits = digits.slice(3);
  else if (digits.startsWith('0091')) digits = digits.slice(4);
  else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

const mobileSchema = Joi.string()
  .max(20)
  .custom((value, helpers) => normalizeMobile(value) ?? helpers.error('any.invalid'))
  .messages({ 'any.invalid': '{{#label}} must be a valid Indian mobile number' });

module.exports = { normalizeMobile, mobileSchema };
