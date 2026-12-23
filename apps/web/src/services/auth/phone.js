/**
 * Indian mobile numbers for Firebase phone sign-in. Only `+91` numbers are accepted in this release.
 *
 * A valid Indian mobile number has ten digits and starts with 6, 7, 8 or 9. The user may type it with
 * spaces or hyphens, with a leading 0, or with a +91 / 91 prefix; the result is always E.164 (`+91XXXXXXXXXX`).
 * Nothing here logs, stores or sends the number anywhere.
 */

/**
 * @param {string} input what the farmer typed
 * @returns {string | null} E.164 number, or null when it is not a valid Indian mobile number
 */
export function normalizeIndianMobile(input) {
  const compact = String(input ?? '').replace(/[\s-]/g, '');
  /** @type {string} */
  let digits;
  if (/^\+91[0-9]{10}$/.test(compact)) digits = compact.slice(3);
  else if (/^91[0-9]{10}$/.test(compact)) digits = compact.slice(2);
  else if (/^0[0-9]{10}$/.test(compact)) digits = compact.slice(1);
  else if (/^[0-9]{10}$/.test(compact)) digits = compact;
  else return null;
  return /^[6-9]/.test(digits) ? `+91${digits}` : null;
}

/**
 * For display to the person who owns the number, e.g. `+91 ••••• ••321`.
 *
 * @param {string | null | undefined} e164
 */
export function maskPhone(e164) {
  const match = /^\+91([0-9]{10})$/.exec(String(e164 ?? ''));
  if (!match) return '';
  return `+91 ••••• ••${/** @type {string} */ (match[1]).slice(-3)}`;
}

/** The one-time code Firebase sends is six digits. */
export const OTP_LENGTH = 6;

/**
 * @param {string} input
 * @returns {string | null} the six digits, or null
 */
export function normalizeOtp(input) {
  const digits = String(input ?? '').replace(/[\s-]/g, '');
  return new RegExp(`^[0-9]{${OTP_LENGTH}}$`).test(digits) ? digits : null;
}
