const crypto = require('node:crypto');
const { Op } = require('sequelize');
const env = require('../../config/env');
const { sequelize, OtpCode } = require('../../database/models');
const { AppError } = require('../../utils/appError');
const { getOtpProvider } = require('./otpProviders');

const OTP_DIGITS = 6;
const HOUR_MS = 3600000;

function generateOtp() {
  return crypto.randomInt(0, 10 ** OTP_DIGITS).toString().padStart(OTP_DIGITS, '0');
}

/** Keyed hash bound to number and purpose: a leaked table cannot be brute-forced offline. */
function hashOtp({ mobile, purpose, otp }) {
  return crypto.createHmac('sha256', env.OTP_HASH_SECRET).update(`${purpose}:${mobile}:${otp}`).digest('hex');
}

function otpMatches(record, otp) {
  const expected = Buffer.from(record.otpHash, 'hex');
  const actual = Buffer.from(hashOtp({ mobile: record.mobile, purpose: record.purpose, otp }), 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function isOtpUsable(record, now = new Date(), maxAttempts = env.OTP_MAX_ATTEMPTS) {
  return !record.consumedAt && !record.invalidatedAt && record.expiresAt > now && record.attempts < maxAttempts;
}

/** Counts a wrong guess; the OTP is invalidated once the limit is reached. */
function recordFailedAttempt(record, maxAttempts = env.OTP_MAX_ATTEMPTS, now = new Date()) {
  record.attempts += 1;
  if (record.attempts >= maxAttempts) record.invalidatedAt = now;
  return record;
}

const tooMany = (message, seconds) =>
  new AppError(429, message, [{ field: 'mobile', message: `Try again in ${seconds} seconds` }], {
    headers: { 'Retry-After': String(seconds) },
  });

/**
 * Creates an OTP for mobile+purpose and, when deliver is true, sends it.
 * Ineligible numbers get the same treatment (record, cooldown, response) minus
 * delivery, so responses do not reveal which numbers have accounts.
 */
async function issueOtp({ mobile, purpose, userId = null, deliver }) {
  const provider = getOtpProvider();
  if (!provider.isAvailable()) {
    throw new AppError(503, provider.unavailableMessage ?? 'OTP delivery is not available');
  }

  const otp = generateOtp();
  const outcome = await sequelize.transaction(async (transaction) => {
    // Serialise requests for the same number so cooldown and limits cannot be raced.
    await sequelize.query('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))', {
      replacements: { key: `otp:${purpose}:${mobile}` },
      transaction,
    });
    const now = Date.now();

    const latest = await OtpCode.findOne({ where: { mobile, purpose }, order: [['createdAt', 'DESC']], transaction });
    const cooldownLeft = latest ? latest.createdAt.getTime() + env.OTP_RESEND_COOLDOWN_SECONDS * 1000 - now : 0;
    if (cooldownLeft > 0) return { error: tooMany('Please wait before requesting another OTP', Math.ceil(cooldownLeft / 1000)) };

    const windowStart = new Date(now - HOUR_MS);
    const recent = { mobile, purpose, createdAt: { [Op.gt]: windowStart } };
    if ((await OtpCode.count({ where: recent, transaction })) >= env.OTP_MAX_REQUESTS_PER_HOUR) {
      const oldest = await OtpCode.min('createdAt', { where: recent, transaction });
      return { error: tooMany('Too many OTP requests for this number', Math.ceil((oldest.getTime() + HOUR_MS - now) / 1000)) };
    }

    await OtpCode.update(
      { invalidatedAt: new Date(now) },
      { where: { mobile, purpose, consumedAt: null, invalidatedAt: null }, transaction },
    );
    const record = await OtpCode.create(
      { userId, mobile, purpose, otpHash: hashOtp({ mobile, purpose, otp }), expiresAt: new Date(now + env.OTP_EXPIRY_SECONDS * 1000) },
      { transaction },
    );
    return { record };
  });
  if (outcome.error) throw outcome.error;

  const result = {
    delivery: provider.name,
    expiresInSeconds: env.OTP_EXPIRY_SECONDS,
    resendAfterSeconds: env.OTP_RESEND_COOLDOWN_SECONDS,
  };
  if (!deliver) return result;

  let sent;
  try {
    sent = await provider.send({ mobile, otp, purpose, expiresInSeconds: env.OTP_EXPIRY_SECONDS });
  } catch (err) {
    await outcome.record.update({ invalidatedAt: new Date() });
    console.error(`OTP delivery via "${provider.name}" failed: ${err.code || err.name}`);
    throw new AppError(502, 'The OTP could not be delivered. Please try again later.');
  }
  // Second guard: a code is only ever echoed on a development machine.
  if (sent?.devOtp && env.NODE_ENV === 'development') result.devOtp = sent.devOtp;
  return result;
}

/**
 * Checks an OTP inside the caller's transaction, locking the active record.
 * A wrong guess is saved here; the caller must commit (not roll back) so it counts.
 * On success the caller decides when to mark it consumed.
 */
async function checkOtp({ mobile, purpose, otp }, transaction) {
  const record = await OtpCode.findOne({
    where: { mobile, purpose, consumedAt: null, invalidatedAt: null, expiresAt: { [Op.gt]: new Date() } },
    order: [['createdAt', 'DESC']],
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (!record || !isOtpUsable(record)) return { ok: false };
  if (!otpMatches(record, otp)) {
    recordFailedAttempt(record);
    await record.save({ transaction });
    return { ok: false };
  }
  return { ok: true, record };
}

module.exports = { generateOtp, hashOtp, otpMatches, isOtpUsable, recordFailedAttempt, issueOtp, checkOtp, OTP_DIGITS };
