import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Firebase adapter against a mocked SDK (no network, no Firebase project). It proves what the app relies on:
 * local persistence, the invisible reCAPTCHA, the OTP flow, token refresh and sign-out, and that the SDK is only
 * loaded when sign-in is actually used.
 */

const sdk = vi.hoisted(() => {
  const user = { phoneNumber: '+919876543210', getIdToken: vi.fn(async () => 'id-token') };
  const auth = { currentUser: /** @type {any} */ (user) };
  const confirmation = { confirm: vi.fn(async () => ({ user })) };
  return {
    user,
    auth,
    confirmation,
    initializeApp: vi.fn(() => ({ name: 'app' })),
    getApps: vi.fn(() => /** @type {any[]} */ ([])),
    getApp: vi.fn(() => ({ name: 'app' })),
    getAuth: vi.fn(() => auth),
    setPersistence: vi.fn(async () => undefined),
    browserLocalPersistence: { type: 'LOCAL' },
    onAuthStateChanged: vi.fn(),
    signInWithPhoneNumber: vi.fn(async () => confirmation),
    signOut: vi.fn(async () => undefined),
    verifierClear: vi.fn(),
    RecaptchaVerifier: vi.fn(
      function RecaptchaVerifier(
        /** @type {any} */ this_,
        /** @type {any} */ _auth,
        /** @type {any} */ container,
        /** @type {any} */ params,
      ) {
        return { container, params, clear: sdk.verifierClear };
      },
    ),
  };
});

vi.mock('firebase/app', () => ({
  initializeApp: sdk.initializeApp,
  getApps: sdk.getApps,
  getApp: sdk.getApp,
}));
vi.mock('firebase/auth', () => ({
  getAuth: sdk.getAuth,
  setPersistence: sdk.setPersistence,
  browserLocalPersistence: sdk.browserLocalPersistence,
  onAuthStateChanged: sdk.onAuthStateChanged,
  signInWithPhoneNumber: sdk.signInWithPhoneNumber,
  signOut: sdk.signOut,
  RecaptchaVerifier: function RecaptchaVerifier(
    /** @type {any} */ auth,
    /** @type {any} */ container,
    /** @type {any} */ params,
  ) {
    sdk.RecaptchaVerifier(null, auth, container, params);
    return { clear: sdk.verifierClear, container, params };
  },
}));

const { createFirebaseAuthService } = await import('./firebaseAuth');
const CONFIG = { apiKey: 'k', authDomain: 'd.firebaseapp.com', projectId: 'demo-project' };

beforeEach(() => {
  vi.clearAllMocks();
  sdk.auth.currentUser = sdk.user;
  sdk.getApps.mockReturnValue([]);
});

describe('createFirebaseAuthService', () => {
  it('does not touch the SDK until it is used', () => {
    createFirebaseAuthService(CONFIG);
    expect(sdk.initializeApp).not.toHaveBeenCalled();
    expect(sdk.getAuth).not.toHaveBeenCalled();
  });

  it('initialises once with the web config and keeps the session across reloads (local persistence)', async () => {
    const service = createFirebaseAuthService(CONFIG);
    await service.sendCode('+919876543210', document.createElement('div'));
    await service.sendCode('+919876543210', document.createElement('div'));
    expect(sdk.initializeApp).toHaveBeenCalledTimes(1);
    expect(sdk.initializeApp).toHaveBeenCalledWith(CONFIG);
    expect(sdk.setPersistence).toHaveBeenCalledWith(sdk.auth, sdk.browserLocalPersistence);
  });

  it('reuses an already initialised Firebase app', async () => {
    sdk.getApps.mockReturnValue([{ name: '[DEFAULT]' }]);
    await createFirebaseAuthService(CONFIG).sendCode(
      '+919876543210',
      document.createElement('div'),
    );
    expect(sdk.initializeApp).not.toHaveBeenCalled();
    expect(sdk.getApp).toHaveBeenCalled();
  });

  it('sends the SMS with an invisible reCAPTCHA rendered into the given container', async () => {
    const container = document.createElement('div');
    await createFirebaseAuthService(CONFIG).sendCode('+919876543210', container);
    expect(sdk.signInWithPhoneNumber).toHaveBeenCalledWith(
      sdk.auth,
      '+919876543210',
      expect.objectContaining({ container, params: { size: 'invisible' } }),
    );
  });

  it('clears the reCAPTCHA and keeps no pending code when sending fails', async () => {
    sdk.signInWithPhoneNumber.mockRejectedValueOnce(
      Object.assign(new Error('x'), { code: 'auth/too-many-requests' }),
    );
    const service = createFirebaseAuthService(CONFIG);
    await expect(
      service.sendCode('+919876543210', document.createElement('div')),
    ).rejects.toMatchObject({
      code: 'auth/too-many-requests',
    });
    expect(sdk.verifierClear).toHaveBeenCalled();
    await expect(service.confirmCode('123456')).rejects.toMatchObject({
      code: 'auth/session-expired',
    });
  });

  it('confirms the code once, then forgets it', async () => {
    const service = createFirebaseAuthService(CONFIG);
    await service.sendCode('+919876543210', document.createElement('div'));
    await service.confirmCode('123456');
    expect(sdk.confirmation.confirm).toHaveBeenCalledWith('123456');
    await expect(service.confirmCode('123456')).rejects.toMatchObject({
      code: 'auth/session-expired',
    });
  });

  it('keeps the pending code when the code is wrong, so the farmer can retry', async () => {
    sdk.confirmation.confirm.mockRejectedValueOnce(
      Object.assign(new Error('x'), { code: 'auth/invalid-verification-code' }),
    );
    const service = createFirebaseAuthService(CONFIG);
    await service.sendCode('+919876543210', document.createElement('div'));
    await expect(service.confirmCode('000000')).rejects.toMatchObject({
      code: 'auth/invalid-verification-code',
    });
    await expect(service.confirmCode('123456')).resolves.toBeUndefined();
  });

  it('reports the signed-in user with a MASKED phone number only', async () => {
    sdk.onAuthStateChanged.mockImplementation((_auth, next) => {
      next(sdk.user);
      return () => undefined;
    });
    const seen = [];
    createFirebaseAuthService(CONFIG).subscribe((user) => seen.push(user));
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toEqual({ maskedPhone: '+91 ••••• ••210' });
    expect(JSON.stringify(seen)).not.toContain('98765');
  });

  it('reports signed out, and stops listening when unsubscribed', async () => {
    const stop = vi.fn();
    sdk.onAuthStateChanged.mockImplementation((_auth, next) => {
      next(null);
      return stop;
    });
    const seen = [];
    const unsubscribe = createFirebaseAuthService(CONFIG).subscribe((user) => seen.push(user));
    await vi.waitFor(() => expect(seen).toEqual([null]));
    unsubscribe();
    expect(stop).toHaveBeenCalled();
  });

  it('returns the current ID token, forcing a refresh on request, and fails when signed out', async () => {
    const service = createFirebaseAuthService(CONFIG);
    await expect(service.getIdToken()).resolves.toBe('id-token');
    expect(sdk.user.getIdToken).toHaveBeenLastCalledWith(false);
    await service.getIdToken(true);
    expect(sdk.user.getIdToken).toHaveBeenLastCalledWith(true);
    sdk.auth.currentUser = null;
    await expect(service.getIdToken()).rejects.toMatchObject({ code: 'auth/no-current-user' });
  });

  it('signs out and clears any pending challenge', async () => {
    const service = createFirebaseAuthService(CONFIG);
    await service.sendCode('+919876543210', document.createElement('div'));
    await service.signOut();
    expect(sdk.signOut).toHaveBeenCalledWith(sdk.auth);
    expect(sdk.verifierClear).toHaveBeenCalled();
    await expect(service.confirmCode('123456')).rejects.toMatchObject({
      code: 'auth/session-expired',
    });
  });
});
