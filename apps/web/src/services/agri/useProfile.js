import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../auth/context';
import { useApiClient } from '../api/context';
import { ApiError } from '../api/errors';
import { describeProfileError, profileApi } from './profile';

/**
 * Loads and saves the signed-in farmer's profile. A 401 triggers ONE retry with a freshly refreshed ID token (a
 * token can expire while the page stays open); if that fails too, the farmer is told to sign in again.
 *
 * @returns {{ status: 'loading' | 'ready' | 'error', profile: import('./profile').Profile | null, reason: string,
 *   saving: boolean, saveError: string, reload: () => void,
 *   save: (form: import('./profile').ProfileForm) => Promise<boolean> }}
 */
export function useProfile() {
  const { service } = useAuth();
  const client = useApiClient();
  const [state, setState] = useState(
    /** @type {{ status: 'loading' | 'ready' | 'error', profile: import('./profile').Profile | null, reason: string }} */ ({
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
    const controller = new AbortController();
    withToken((token) => profileApi.get(client, token, controller.signal))
      .then((profile) => {
        if (!controller.signal.aborted) setState({ status: 'ready', profile, reason: '' });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.kind === 'aborted') return;
        setState({ status: 'error', profile: null, reason: describeProfileError(error) });
      });
    return () => controller.abort();
  }, [client, withToken, attempt]);

  const save = useCallback(
    async (/** @type {import('./profile').ProfileForm} */ form) => {
      setSaving(true);
      setSaveError('');
      try {
        const profile = await withToken((token) => profileApi.save(client, token, form));
        if (mounted.current) setState({ status: 'ready', profile, reason: '' });
        return true;
      } catch (error) {
        if (mounted.current) setSaveError(describeProfileError(error));
        return false;
      } finally {
        if (mounted.current) setSaving(false);
      }
    },
    [client, withToken],
  );

  const reload = useCallback(() => {
    setState({ status: 'loading', profile: null, reason: '' });
    setAttempt((n) => n + 1);
  }, []);

  return { ...state, saving, saveError, reload, save };
}
