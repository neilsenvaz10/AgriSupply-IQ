import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../auth/context';
import { useApiClient } from '../api/context';
import { ApiError } from '../api/errors';
import { describeProfileError, profileApi } from './profile';

/**
 * Loads and saves the signed-in farmer's profile. A 401 triggers ONE retry with a freshly refreshed ID token (a
 * token can expire while the page stays open); if that fails too, the farmer is told to sign in again.
 *
 * When `enabled` is false (e.g., anonymous visitors on public screens via `useOptionalProfile`), it sends zero
 * requests, never accesses an auth token, and keeps `profile: null` so another account's data is never exposed.
 *
 * @param {{ enabled?: boolean }} [options]
 * @returns {{ status: 'unavailable' | 'loading' | 'ready' | 'error', profile: import('./profile').Profile | null, reason: string,
 *   saving: boolean, saveError: string, reload: () => void,
 *   save: (form: import('./profile').ProfileForm) => Promise<boolean> }}
 */
export function useProfile({ enabled = true } = {}) {
  const { status: authStatus, service, sessionEpoch = 0 } = useAuth();
  const client = useApiClient();
  // Key by auth status + monotonic session epoch (never by masked phone suffix or raw UID) so even
  // two distinct accounts sharing the same last four digits never reuse cached profile state.
  const sessionKey = enabled && service ? `${authStatus}:${sessionEpoch}` : 'disabled';
  const [state, setState] = useState(
    /** @type {{ sessionKey: string, attempt: number, status: 'unavailable' | 'loading' | 'ready' | 'error', profile: import('./profile').Profile | null, reason: string }} */ ({
      sessionKey: 'disabled',
      attempt: 0,
      status: 'loading',
      profile: null,
      reason: '',
    }),
  );
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /**
   * @template T
   * @param {(token: string) => Promise<T>} call
   */
  const withToken = useCallback(
    async (call) => {
      if (!service) throw new Error('not signed in');
      try {
        return await call(await service.getIdToken());
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
        return call(await service.getIdToken(true));
      }
    },
    [service],
  );

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    withToken((token) => profileApi.get(client, token, controller.signal))
      .then((profile) => {
        if (!controller.signal.aborted) {
          setState({ sessionKey, attempt, status: 'ready', profile, reason: '' });
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.kind === 'aborted') return;
        setState({
          sessionKey,
          attempt,
          status: 'error',
          profile: null,
          reason: describeProfileError(error),
        });
      });
    return () => controller.abort();
  }, [client, withToken, enabled, sessionKey, attempt]);

  const save = useCallback(
    async (/** @type {import('./profile').ProfileForm} */ form) => {
      setSaving(true);
      setSaveError('');
      try {
        const profile = await withToken((token) => profileApi.save(client, token, form));
        if (mounted.current) {
          setState({ sessionKey, attempt, status: 'ready', profile, reason: '' });
        }
        return true;
      } catch (error) {
        if (mounted.current) setSaveError(describeProfileError(error));
        return false;
      } finally {
        if (mounted.current) setSaving(false);
      }
    },
    [client, withToken, sessionKey, attempt],
  );

  const reload = useCallback(() => {
    setState({ sessionKey, attempt, status: 'loading', profile: null, reason: '' });
    setAttempt((n) => n + 1);
  }, [sessionKey, attempt]);

  if (!enabled) {
    return {
      status: 'unavailable',
      profile: null,
      reason: 'Sign in on Profile to load saved preferences.',
      saving: false,
      saveError: '',
      reload,
      save,
    };
  }
  if (state.sessionKey !== sessionKey || state.attempt !== attempt) {
    return {
      status: 'loading',
      profile: null,
      reason: '',
      saving,
      saveError,
      reload,
      save,
    };
  }
  return {
    status: state.status,
    profile: state.profile,
    reason: state.reason,
    saving,
    saveError,
    reload,
    save,
  };
}

/**
 * Loads the farmer's saved profile ONLY when signed in; returns `unavailable` with zero requests and
 * zero token lookups when signed out or when sign-in is unavailable.
 */
export function useOptionalProfile() {
  const { status, service } = useAuth();
  return useProfile({ enabled: status === 'signed-in' && service !== null });
}
