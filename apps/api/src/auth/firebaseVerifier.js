/**
 * Verification of Firebase ID tokens (Milestone 13.1).
 *
 * The API accepts a token only if Firebase's public keys verify its signature and it was issued for THIS Firebase
 * project and has not expired. That needs no secret: only the project id is configured, so no service-account key
 * is stored or loaded by this process. The farmer's identity is `uid` from the VERIFIED token; nothing the client
 * sends in a body, path or query is ever treated as an identity.
 *
 * Product rule: the sign-in method is phone OTP. A token from another provider of the same Firebase project
 * (for example an anonymous or e-mail account) is rejected, so enabling another provider later in the console
 * cannot silently create farmer accounts.
 *
 * `firebase-admin` is imported on first use, so tests and deployments without Firebase never load it.
 */

export const REQUIRED_SIGN_IN_PROVIDER = 'phone';
const APP_NAME = 'fasalytics-auth';
const SERVICE_FAILURE_CODES = new Set([
  'app/network-error',
  'app/network-timeout',
  'app/invalid-credential',
  'app/internal-error',
  'auth/internal-error',
]);

/**
 * Resolves with the verified uid, or rejects. Rejections never carry the token.
 *
 * @callback TokenVerifier
 * @param {string} idToken
 * @returns {Promise<{ uid: string }>}
 */

/** Thrown for every token that must not be trusted. The message is generic by design. */
export class InvalidTokenError extends Error {
  constructor() {
    super('The ID token is not valid.');
    this.name = 'InvalidTokenError';
  }
}

/**
 * @typedef {object} DecodedToken
 * @property {string} uid
 * @property {{ sign_in_provider?: string } | undefined} [firebase]
 */

/**
 * Applies the product rules to a decoded, signature-checked token.
 *
 * @param {DecodedToken | null | undefined} decoded
 * @returns {{ uid: string }}
 */
export function acceptDecodedToken(decoded) {
  const uid = decoded?.uid;
  if (typeof uid !== 'string' || uid === '' || uid.length > 128) throw new InvalidTokenError();
  if (decoded?.firebase?.sign_in_provider !== REQUIRED_SIGN_IN_PROVIDER) {
    throw new InvalidTokenError();
  }
  return { uid };
}

/**
 * @param {{ projectId: string, loadAdmin?: () => Promise<{ verifyIdToken: (token: string) => Promise<DecodedToken> }> }} options
 *   `loadAdmin` is injectable for tests; the default loads `firebase-admin`.
 * @returns {TokenVerifier}
 */
export function createFirebaseVerifier({ projectId, loadAdmin }) {
  /** @type {Promise<{ verifyIdToken: (token: string) => Promise<DecodedToken> }> | undefined} */
  let auth;
  const defaultLoad = async () => {
    const [{ getApps, getApp, initializeApp }, { getAuth }] = await Promise.all([
      import('firebase-admin/app'),
      import('firebase-admin/auth'),
    ]);
    const app = getApps().some((a) => a.name === APP_NAME)
      ? getApp(APP_NAME)
      : initializeApp({ projectId }, APP_NAME);
    return getAuth(app);
  };
  return async (idToken) => {
    auth ??= (loadAdmin ?? defaultLoad)();
    let decoded;
    try {
      decoded = await (await auth).verifyIdToken(idToken);
    } catch (error) {
      // Expired, malformed, wrong project or bad signature: "not valid". A failure of Firebase itself (the public
      // key endpoint is unreachable) is NOT the farmer's fault: it must not look like a rejected credential, or
      // the web app would sign a legitimate farmer out. Only the error code is inspected, never the message.
      const code = String(/** @type {{ code?: unknown }} */ (error ?? {}).code ?? '');
      if (SERVICE_FAILURE_CODES.has(code))
        throw new Error('firebase unavailable', { cause: error });
      throw new InvalidTokenError();
    }
    return acceptDecodedToken(decoded);
  };
}
