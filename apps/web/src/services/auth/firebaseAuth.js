import { maskPhone } from './phone';

/**
 * The browser's connection to Firebase phone authentication (Milestone 13.1).
 *
 * Everything the app needs from Firebase is behind this small interface, so pages and tests never touch the SDK:
 *
 *   subscribe(listener)            -> unsubscribe; listener gets `{ maskedPhone }` when signed in, `null` otherwise
 *   sendCode(e164, container)      -> sends an SMS (invisible reCAPTCHA is rendered into `container`)
 *   confirmCode(code)              -> completes sign-in with the SMS code
 *   resetChallenge()               -> forgets a pending code and clears the reCAPTCHA
 *   signOut()
 *   getIdToken(forceRefresh)       -> a current Firebase ID token for the API
 *
 * The Firebase SDK is imported on first use, so farmers who only browse prices never download it. Sign-in persists
 * across reloads (browser local persistence) until the farmer signs out. OTP codes and ID tokens are never stored,
 * logged or exposed by this module.
 *
 * @typedef {object} AuthService
 * @property {(listener: (user: { maskedPhone: string } | null) => void) => () => void} subscribe
 * @property {(e164: string, container: HTMLElement) => Promise<void>} sendCode
 * @property {(code: string) => Promise<void>} confirmCode
 * @property {() => void} resetChallenge
 * @property {() => Promise<void>} signOut
 * @property {(forceRefresh?: boolean) => Promise<string>} getIdToken
 */

/**
 * @param {import('../../config/firebase').FirebaseWebConfig} config
 * @returns {AuthService}
 */
export function createFirebaseAuthService(config) {
  /** @type {Promise<{ auth: any, sdk: any }> | undefined} */
  let loaded;
  /** @type {any} */
  let confirmation = null;
  /** @type {any} */
  let verifier = null;

  const load = () => {
    loaded ??= (async () => {
      const [appSdk, authSdk] = await Promise.all([
        import('firebase/app'),
        import('firebase/auth'),
      ]);
      const app = appSdk.getApps().length > 0 ? appSdk.getApp() : appSdk.initializeApp(config);
      const auth = authSdk.getAuth(app);
      await authSdk.setPersistence(auth, authSdk.browserLocalPersistence);
      return { auth, sdk: authSdk };
    })();
    return loaded;
  };
  const clearVerifier = () => {
    try {
      verifier?.clear();
    } catch {
      // The widget may already be gone with its container.
    }
    verifier = null;
  };

  return {
    subscribe(listener) {
      let stopped = false;
      /** @type {(() => void) | undefined} */
      let unsubscribe;
      load()
        .then(({ auth, sdk }) => {
          if (stopped) return;
          unsubscribe = sdk.onAuthStateChanged(
            auth,
            (/** @type {any} */ user) =>
              listener(user ? { maskedPhone: maskPhone(user.phoneNumber) } : null),
            () => listener(null),
          );
        })
        .catch(() => listener(null));
      return () => {
        stopped = true;
        unsubscribe?.();
      };
    },
    async sendCode(e164, container) {
      const { auth, sdk } = await load();
      clearVerifier();
      verifier = new sdk.RecaptchaVerifier(auth, container, { size: 'invisible' });
      try {
        confirmation = await sdk.signInWithPhoneNumber(auth, e164, verifier);
      } catch (error) {
        clearVerifier();
        confirmation = null;
        throw error;
      }
    },
    async confirmCode(code) {
      if (!confirmation)
        throw Object.assign(new Error('no pending code'), { code: 'auth/session-expired' });
      await confirmation.confirm(code);
      confirmation = null;
      clearVerifier();
    },
    resetChallenge() {
      confirmation = null;
      clearVerifier();
    },
    async signOut() {
      const { auth, sdk } = await load();
      confirmation = null;
      clearVerifier();
      await sdk.signOut(auth);
    },
    async getIdToken(forceRefresh = false) {
      const { auth } = await load();
      if (!auth.currentUser)
        throw Object.assign(new Error('not signed in'), { code: 'auth/no-current-user' });
      return auth.currentUser.getIdToken(forceRefresh);
    },
  };
}
