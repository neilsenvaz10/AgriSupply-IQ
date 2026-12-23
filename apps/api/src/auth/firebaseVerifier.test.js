import { describe, expect, it, vi } from 'vitest';
import {
  InvalidTokenError,
  REQUIRED_SIGN_IN_PROVIDER,
  acceptDecodedToken,
  createFirebaseVerifier,
} from './firebaseVerifier.js';

const phoneToken = (uid = 'uid-123') => ({ uid, firebase: { sign_in_provider: 'phone' } });
const verifierWith = (verifyIdToken) =>
  createFirebaseVerifier({
    projectId: 'fasalytics-test',
    loadAdmin: async () => ({ verifyIdToken }),
  });

describe('acceptDecodedToken', () => {
  it('accepts a phone-provider token and returns only the uid', () => {
    expect(acceptDecodedToken(/** @type {any} */ ({ ...phoneToken(), extra: 'ignored' }))).toEqual({
      uid: 'uid-123',
    });
  });

  it.each([
    ['no uid', { firebase: { sign_in_provider: 'phone' } }],
    ['empty uid', { uid: '', firebase: { sign_in_provider: 'phone' } }],
    ['over-long uid', { uid: 'x'.repeat(129), firebase: { sign_in_provider: 'phone' } }],
    ['anonymous provider', { uid: 'u', firebase: { sign_in_provider: 'anonymous' } }],
    ['e-mail provider', { uid: 'u', firebase: { sign_in_provider: 'password' } }],
    ['no provider', { uid: 'u' }],
    ['nothing', null],
  ])('rejects %s', (_name, decoded) => {
    expect(() => acceptDecodedToken(/** @type {any} */ (decoded))).toThrow(InvalidTokenError);
  });

  it('requires the phone provider (the product signs farmers in by OTP only)', () => {
    expect(REQUIRED_SIGN_IN_PROVIDER).toBe('phone');
  });
});

describe('createFirebaseVerifier', () => {
  it('returns the verified uid and passes the token to Firebase unchanged', async () => {
    const verifyIdToken = vi.fn(async () => phoneToken('farmer-1'));
    await expect(verifierWith(verifyIdToken)('the.token.value')).resolves.toEqual({
      uid: 'farmer-1',
    });
    expect(verifyIdToken).toHaveBeenCalledWith('the.token.value');
  });

  it.each(['auth/id-token-expired', 'auth/argument-error', 'auth/invalid-id-token', 'x'])(
    'maps the Firebase rejection %s to InvalidTokenError without carrying the token',
    async (code) => {
      const failing = verifierWith(async () => {
        throw Object.assign(new Error('secret-token-text'), { code });
      });
      const error = await failing('secret-token-text').catch((e) => e);
      expect(error).toBeInstanceOf(InvalidTokenError);
      expect(String(error.message)).not.toContain('secret-token-text');
    },
  );

  it.each(['app/network-error', 'app/network-timeout', 'auth/internal-error'])(
    'does not blame the farmer when Firebase itself fails (%s)',
    async (code) => {
      const failing = verifierWith(async () => {
        throw Object.assign(new Error('boom'), { code });
      });
      const error = await failing('t').catch((e) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(InvalidTokenError);
    },
  );

  it('rejects a token that Firebase accepts but that is not a phone sign-in', async () => {
    const anonymous = verifierWith(async () => ({
      uid: 'u',
      firebase: { sign_in_provider: 'anonymous' },
    }));
    await expect(anonymous('t')).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it('loads firebase-admin once and only when first used', async () => {
    const loadAdmin = vi.fn(async () => ({ verifyIdToken: async () => phoneToken() }));
    const verify = createFirebaseVerifier({ projectId: 'fasalytics-test', loadAdmin });
    expect(loadAdmin).not.toHaveBeenCalled();
    await verify('a');
    await verify('b');
    expect(loadAdmin).toHaveBeenCalledTimes(1);
  });
});
