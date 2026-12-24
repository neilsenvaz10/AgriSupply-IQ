import { useEffect, useMemo, useState } from 'react';
import { readFirebaseConfig } from '../../config/firebase';
import { AuthContext, SIGN_IN_UNAVAILABLE } from './context';
import { createFirebaseAuthService } from './firebaseAuth';

/** The service built from the build's Firebase configuration, or null when it is incomplete. */
function defaultService() {
  const { config } = readFirebaseConfig();
  return config ? createFirebaseAuthService(config) : null;
}

/**
 * @param {{ service?: import('./firebaseAuth').AuthService | null, children: import('react').ReactNode }} props
 *   `service` is injectable for tests; by default it is built from the Firebase configuration (or absent).
 */
export function AuthProvider({ service = undefined, children }) {
  const resolved = useMemo(() => (service === undefined ? defaultService() : service), [service]);
  const [session, setSession] = useState(
    /** @type {{ service: import('./firebaseAuth').AuthService | null, user: { maskedPhone: string } | null, known: boolean, epoch: number }} */ ({
      service: null,
      user: null,
      known: false,
      epoch: 0,
    }),
  );

  useEffect(() => {
    if (!resolved) return undefined;
    return resolved.subscribe((user) =>
      setSession((prev) => ({ service: resolved, user, known: true, epoch: prev.epoch + 1 })),
    );
  }, [resolved]);

  const value = useMemo(() => {
    if (!resolved) return SIGN_IN_UNAVAILABLE;
    if (session.service !== resolved || !session.known) {
      return /** @type {import('./context').AuthState} */ ({
        status: 'loading',
        user: null,
        service: resolved,
        sessionEpoch: session.epoch,
      });
    }
    return /** @type {import('./context').AuthState} */ ({
      status: session.user ? 'signed-in' : 'signed-out',
      user: session.user,
      service: resolved,
      sessionEpoch: session.epoch,
    });
  }, [resolved, session]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
