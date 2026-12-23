import { vi } from 'vitest';

/**
 * A sign-in service double for tests: no Firebase, no network. Signing in with any code succeeds unless
 * `confirmCode` is overridden. `emit(user)` simulates Firebase reporting a (restored or ended) session.
 *
 * @param {{ user?: { maskedPhone: string } | null }} [options]
 */
export function createFakeAuth({ user = null } = {}) {
  /** @type {((user: { maskedPhone: string } | null) => void) | null} */
  let listener = null;
  let current = user;
  const service = {
    subscribe: vi.fn((/** @type {(u: { maskedPhone: string } | null) => void} */ next) => {
      listener = next;
      queueMicrotask(() => next(current));
      return () => {
        listener = null;
      };
    }),
    sendCode: vi.fn(async () => undefined),
    confirmCode: vi.fn(async () => {
      current = { maskedPhone: '+91 ••••• ••321' };
      listener?.(current);
    }),
    resetChallenge: vi.fn(),
    signOut: vi.fn(async () => {
      current = null;
      listener?.(null);
    }),
    getIdToken: vi.fn(async (/** @type {boolean | undefined} */ force) =>
      force ? 'token-refreshed' : 'token-initial',
    ),
  };
  return {
    service,
    /** @param {{ maskedPhone: string } | null} next */
    emit(next) {
      current = next;
      listener?.(next);
    },
  };
}

export const SIGNED_IN = { maskedPhone: '+91 ••••• ••321' };
