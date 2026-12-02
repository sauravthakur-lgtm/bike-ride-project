/**
 * Money helpers. Amounts are handled as integer minor units (paise) so that no
 * floating-point arithmetic touches money; the database stores NUMERIC(10, 2).
 */

/** "12.5", "12.50" or 12.5 -> 1250. Accepts at most two decimals. */
function toMinor(value) {
  const text = typeof value === 'number' ? value.toFixed(2) : String(value).trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new TypeError(`Not a money amount: ${value}`);
  const minor = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
  return match[1] ? -minor : minor;
}

/** 1250 -> "12.50"; -40 -> "-0.40". */
function formatMinor(minor) {
  if (!Number.isSafeInteger(minor)) throw new TypeError(`Not an integer amount: ${minor}`);
  const abs = Math.abs(minor);
  return `${minor < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** numerator / denominator rounded half-up, for non-negative safe integers. */
function divideRoundHalfUp(numerator, denominator) {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || numerator < 0 || denominator <= 0) {
    throw new TypeError('divideRoundHalfUp expects non-negative safe integers');
  }
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

module.exports = { toMinor, formatMinor, divideRoundHalfUp };
