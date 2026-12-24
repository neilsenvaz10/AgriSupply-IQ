import { createContext, useContext } from 'react';

/**
 * Who is signed in, for the whole app. Four states:
 *   `unavailable`  sign-in is not configured for this build (public pages are unaffected)
 *   `loading`      the stored session is being checked
 *   `signed-out`
 *   `signed-in`    `user.maskedPhone` is shown to the farmer; nothing else about them is kept here
 *
 * @typedef {'unavailable' | 'loading' | 'signed-out' | 'signed-in'} AuthStatus
 * @typedef {{ status: AuthStatus, user: { maskedPhone: string } | null, service: import('./firebaseAuth').AuthService | null, sessionEpoch?: number }} AuthState
 */

/** @type {AuthState} */
export const SIGN_IN_UNAVAILABLE = {
  status: 'unavailable',
  user: null,
  service: null,
  sessionEpoch: 0,
};
export const AuthContext = createContext(SIGN_IN_UNAVAILABLE);

export function useAuth() {
  return useContext(AuthContext);
}
