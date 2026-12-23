/**
 * Plain-language messages for sign-in failures. Firebase's own messages are never shown: they can contain the phone
 * number or internal detail, and they are not written for farmers. Only the error CODE is read.
 */

/** @type {Record<string, string>} */
const MESSAGES = {
  'auth/invalid-phone-number': 'That mobile number does not look right. Enter 10 digits.',
  'auth/missing-phone-number': 'Enter your mobile number.',
  'auth/invalid-verification-code': 'That code is not correct. Check the SMS and try again.',
  'auth/missing-verification-code': 'Enter the 6-digit code from the SMS.',
  'auth/code-expired': 'That code has expired. Ask for a new code.',
  'auth/session-expired': 'That code has expired. Ask for a new code.',
  'auth/too-many-requests': 'Too many attempts. Please wait a while before trying again.',
  'auth/quota-exceeded': 'Sign-in is busy right now. Please try again later.',
  'auth/captcha-check-failed': 'We could not confirm you are not a robot. Please try again.',
  'auth/network-request-failed': 'No connection. Check your internet and try again.',
  'auth/operation-not-allowed': 'Phone sign-in is not enabled for this app yet.',
  'auth/app-not-authorized': 'This app is not allowed to use phone sign-in yet.',
  'auth/unauthorized-domain': 'This website address is not allowed to use phone sign-in yet.',
  'auth/user-disabled': 'This account has been disabled.',
  'auth/internal-error': 'Something went wrong on our side. Please try again.',
};

export const GENERIC_SIGN_IN_ERROR = 'Sign-in did not work. Please try again.';

/**
 * @param {unknown} error
 * @returns {string}
 */
export function describeSignInError(error) {
  const code = String(/** @type {{ code?: unknown }} */ (error ?? {}).code ?? '');
  return MESSAGES[code] ?? GENERIC_SIGN_IN_ERROR;
}
