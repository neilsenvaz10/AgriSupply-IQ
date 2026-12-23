import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RESEND_COOLDOWN_SECONDS } from '../components/auth/SignInPanel';
import { createFakeAuth, SIGNED_IN } from '../test/fakeAuth';
import {
  COMMODITIES,
  MARKETS,
  STATES,
  healthyHandlers,
  id,
  mockFetch,
} from '../test/historicalFixtures';
import { renderApp } from '../test/renderApp';

/**
 * Sign-in and the saved profile (Milestone 13.1) with a fake sign-in service and a fake API: no Firebase, no
 * network. Names and ids are synthetic fixtures.
 */

const STATE_ID = STATES[0].id;
const DISTRICT_ID = id(31);
const MARKET_ID = MARKETS[0].id;
const CROP_A = COMMODITIES[0].id;
const CROP_B = COMMODITIES[1].id;

const EMPTY_PROFILE = {
  state: null,
  district: null,
  market: null,
  commodities: [],
  updated_at: null,
};
const SAVED_PROFILE = {
  state: { id: STATE_ID, name: STATES[0].name },
  district: { id: DISTRICT_ID, name: 'SYNTHETIC DISTRICT' },
  market: { id: MARKET_ID, name: MARKETS[0].name },
  commodities: [{ id: CROP_A, name: COMMODITIES[0].name }],
  updated_at: '2026-12-23T10:00:00.000Z',
};
const profileBody = (data) => ({ data, meta: { notice: 'Your saved preferences.' } });

/**
 * A fake API: the public registries from the fixtures plus `/api/v1/me`, whose handler sees the request init.
 *
 * @param {(init: RequestInit) => { status?: number, body?: unknown }} me
 */
function apiWith(me) {
  const base = mockFetch(healthyHandlers());
  return vi.fn(async (input, init) => {
    if (new URL(String(input)).pathname === '/api/v1/me') {
      const { status = 200, body = {} } = me(init ?? {});
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return base(input, init);
  });
}
const meCalls = (fetchImpl) =>
  fetchImpl.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/api/v1/me');
const authorizationOf = (init) => /** @type {any} */ (init?.headers)?.Authorization;

afterEach(() => {
  vi.useRealTimers();
});

describe('/profile when the visitor is not signed in', () => {
  it('keeps the page public but shows only the sign-in panel, and requests nothing personal', async () => {
    const { service } = createFakeAuth();
    const fetchImpl = apiWith(() => ({ status: 401, body: {} }));
    renderApp('/profile', { fetchImpl, auth: service });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Profile and preferences' }),
    ).toBeVisible();
    expect(
      await screen.findByRole('heading', { name: /sign in with your mobile number/i }),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /save preferences/i })).not.toBeInTheDocument();
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
    expect(meCalls(fetchImpl)).toHaveLength(0);
    expect(service.getIdToken).not.toHaveBeenCalled();
  });

  it('says so, and offers no form, when sign-in is not configured for this build', async () => {
    const fetchImpl = apiWith(() => ({ status: 401 }));
    renderApp('/profile', { fetchImpl });
    expect(await screen.findByText(/sign-in is not available yet/i)).toBeVisible();
    expect(screen.queryByLabelText('Mobile number')).not.toBeInTheDocument();
    expect(meCalls(fetchImpl)).toHaveLength(0);
  });

  it('shows a loading state while the stored session is checked', async () => {
    const { service } = createFakeAuth();
    service.subscribe.mockImplementation(() => () => undefined); // Firebase has not answered yet
    renderApp('/profile', { fetchImpl: apiWith(() => ({})), auth: service });
    expect(
      await screen.findByRole('status', { name: /checking your sign-in/i }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Mobile number')).not.toBeInTheDocument();
  });
});

describe('public pages need no sign-in and carry no credential', () => {
  it.each(['/dashboard', '/markets', '/commodities', '/forecast'])(
    '%s loads for an anonymous visitor and sends no Authorization header',
    async (path) => {
      const { service } = createFakeAuth();
      const fetchImpl = apiWith(() => ({ status: 401 }));
      renderApp(path, { fetchImpl, auth: service });
      await screen.findByRole('main');
      expect(screen.queryByRole('heading', { name: /sign in/i })).not.toBeInTheDocument();
      await waitFor(() => expect(fetchImpl).toHaveBeenCalled());
      expect(meCalls(fetchImpl)).toHaveLength(0);
      for (const [, init] of fetchImpl.mock.calls) expect(authorizationOf(init)).toBeUndefined();
    },
  );

  it.each(['/markets', '/commodities'])(
    '%s sends no /api/v1/me request and no Authorization header even while a farmer is signed in',
    async (path) => {
      const { service } = createFakeAuth({ user: SIGNED_IN });
      const fetchImpl = apiWith(() => ({ body: profileBody(EMPTY_PROFILE) }));
      renderApp(path, { fetchImpl, auth: service });
      await screen.findByRole('main');
      await waitFor(() => expect(fetchImpl).toHaveBeenCalled());
      expect(meCalls(fetchImpl)).toHaveLength(0);
      expect(service.getIdToken).not.toHaveBeenCalled();
      for (const [, init] of fetchImpl.mock.calls) expect(authorizationOf(init)).toBeUndefined();
    },
  );

  it.each(['/dashboard', '/forecast'])(
    '%s reads only /api/v1/me with the token for defaults and never attaches Authorization to public market endpoints',
    async (path) => {
      const { service } = createFakeAuth({ user: SIGNED_IN });
      const fetchImpl = apiWith(() => ({ body: profileBody(EMPTY_PROFILE) }));
      renderApp(path, { fetchImpl, auth: service });
      await screen.findByRole('main');
      await waitFor(() => expect(meCalls(fetchImpl)).toHaveLength(1));
      expect(authorizationOf(meCalls(fetchImpl)[0][1])).toBe('Bearer token-initial');
      const publicCalls = fetchImpl.mock.calls.filter(
        ([url]) => new URL(String(url)).pathname !== '/api/v1/me',
      );
      expect(publicCalls.length).toBeGreaterThan(0);
      for (const [, init] of publicCalls) expect(authorizationOf(init)).toBeUndefined();
    },
  );
});

describe('phone sign-in', () => {
  const phoneBox = () => screen.findByLabelText('Mobile number');

  it('rejects a number that is not an Indian mobile number without sending an SMS', async () => {
    const { service } = createFakeAuth();
    renderApp('/profile', { fetchImpl: apiWith(() => ({})), auth: service });
    fireEvent.change(await phoneBox(), { target: { value: '12345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/10-digit indian mobile number/i);
    expect(service.sendCode).not.toHaveBeenCalled();
  });

  it('sends the code to the +91 number and then asks for it, showing the number masked', async () => {
    const { service } = createFakeAuth();
    renderApp('/profile', { fetchImpl: apiWith(() => ({})), auth: service });
    fireEvent.change(await phoneBox(), { target: { value: '98765 43210' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    const code = await screen.findByLabelText(/code from sms/i);
    expect(service.sendCode).toHaveBeenCalledWith('+919876543210', expect.any(HTMLElement));
    expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    const status = screen.getByText(/we sent a 6-digit code/i);
    expect(status).toHaveTextContent('+91 ••••• ••210');
    expect(document.body.textContent).not.toContain('98765');
  });

  it('shows a plain message when sending fails, and stays on the number step', async () => {
    const { service } = createFakeAuth();
    service.sendCode.mockRejectedValueOnce(
      Object.assign(new Error('Firebase: +919876543210'), { code: 'auth/too-many-requests' }),
    );
    renderApp('/profile', { fetchImpl: apiWith(() => ({})), auth: service });
    fireEvent.change(await phoneBox(), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/too many attempts/i);
    expect(document.body.textContent).not.toContain('9876543210');
    expect(screen.getByLabelText('Mobile number')).toBeInTheDocument();
  });

  it('enforces a resend cooldown, then allows another SMS', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { service } = createFakeAuth();
    renderApp('/profile', { fetchImpl: apiWith(() => ({})), auth: service });
    fireEvent.change(await phoneBox(), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    const resend = await screen.findByRole('button', { name: /resend code in 30s/i });
    expect(resend).toBeDisabled();
    expect(RESEND_COOLDOWN_SECONDS).toBe(30);
    // One second at a time: each tick re-renders and schedules the next.
    const tick = async (/** @type {number} */ seconds) => {
      for (let i = 0; i < seconds; i += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
      }
    };
    await tick(10);
    expect(screen.getByRole('button', { name: /resend code in 20s/i })).toBeDisabled();
    await tick(19);
    expect(screen.getByRole('button', { name: /resend code in 1s/i })).toBeDisabled();
    await tick(1);
    const ready = screen.getByRole('button', { name: 'Resend code' });
    expect(ready).toBeEnabled();
    fireEvent.click(ready);
    await waitFor(() => expect(service.sendCode).toHaveBeenCalledTimes(2));
    expect(service.sendCode).toHaveBeenLastCalledWith('+919876543210', expect.any(HTMLElement));
    expect(await screen.findByRole('button', { name: /resend code in 30s/i })).toBeDisabled();
  });

  it('rejects a code that is not six digits locally, and shows a plain message for a wrong code', async () => {
    const { service } = createFakeAuth();
    service.confirmCode.mockRejectedValueOnce(
      Object.assign(new Error('x'), { code: 'auth/invalid-verification-code' }),
    );
    renderApp('/profile', { fetchImpl: apiWith(() => ({})), auth: service });
    fireEvent.change(await phoneBox(), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    const code = await screen.findByLabelText(/code from sms/i);
    fireEvent.change(code, { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: /verify and sign in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/6-digit code/i);
    expect(service.confirmCode).not.toHaveBeenCalled();
    fireEvent.change(code, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: /verify and sign in/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/not correct/i));
    expect(screen.getByLabelText(/code from sms/i)).toBeInTheDocument();
  });

  it('lets the farmer change the number, discarding the pending code', async () => {
    const { service } = createFakeAuth();
    renderApp('/profile', { fetchImpl: apiWith(() => ({})), auth: service });
    fireEvent.change(await phoneBox(), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Change number' }));
    expect(service.resetChallenge).toHaveBeenCalled();
    expect(await phoneBox()).toBeInTheDocument();
  });

  it('signs in with the right code and then loads the profile with the farmer’s token', async () => {
    const { service } = createFakeAuth();
    const fetchImpl = apiWith(() => ({ body: profileBody(EMPTY_PROFILE) }));
    renderApp('/profile', { fetchImpl, auth: service });
    fireEvent.change(await phoneBox(), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    fireEvent.change(await screen.findByLabelText(/code from sms/i), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: /verify and sign in/i }));
    expect(await screen.findByRole('button', { name: /sign out/i })).toBeVisible();
    expect(service.confirmCode).toHaveBeenCalledWith('123456');
    await waitFor(() => expect(meCalls(fetchImpl)).toHaveLength(1));
    expect(authorizationOf(meCalls(fetchImpl)[0][1])).toBe('Bearer token-initial');
  });
});

describe('the saved profile', () => {
  const stateBox = () => screen.findByLabelText('State');

  it('loads the saved profile with a Bearer token and shows it', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    const fetchImpl = apiWith(() => ({ body: profileBody(SAVED_PROFILE) }));
    renderApp('/profile', { fetchImpl, auth: service });
    expect(await screen.findByText(/signed in as/i)).toHaveTextContent('+91 ••••• ••321');
    await waitFor(() => expect(screen.getByLabelText('State')).toHaveValue(STATE_ID));
    await waitFor(() => expect(screen.getByLabelText('District')).toHaveValue(DISTRICT_ID));
    expect(screen.getByRole('combobox', { name: 'Preferred mandi' })).toHaveValue(MARKETS[0].name);
    const crops = screen.getByRole('list', { name: /commodities you follow/i });
    expect(within(crops).getByText(COMMODITIES[0].name)).toBeVisible();
    const [url, init] = meCalls(fetchImpl)[0];
    expect(new URL(String(url)).search).toBe('');
    expect(init.method).toBe('GET');
    expect(authorizationOf(init)).toBe('Bearer token-initial');
    expect(screen.getByRole('button', { name: /save preferences/i })).toBeDisabled();
  });

  it('gives an empty profile empty controls, with choices only from the registries', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    renderApp('/profile', {
      fetchImpl: apiWith(() => ({ body: profileBody(EMPTY_PROFILE) })),
      auth: service,
    });
    const state = await stateBox();
    await waitFor(() => expect(state).toBeEnabled());
    expect(
      within(state)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Select a state', ...STATES.map((s) => s.name)]);
    expect(screen.getByLabelText('District')).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Preferred mandi' })).toBeDisabled();
    expect(screen.getByText(/not following any commodity yet/i)).toBeVisible();
  });

  it('saves state, district, mandi and crops as ids, and confirms', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    let saved = null;
    const fetchImpl = apiWith((init) => {
      if (init.method === 'PUT') {
        saved = JSON.parse(String(init.body));
        return {
          body: profileBody({
            ...SAVED_PROFILE,
            commodities: [
              { id: CROP_A, name: COMMODITIES[0].name },
              { id: CROP_B, name: COMMODITIES[1].name },
            ],
          }),
        };
      }
      return { body: profileBody(EMPTY_PROFILE) };
    });
    renderApp('/profile', { fetchImpl, auth: service });
    const state = await stateBox();
    await waitFor(() => expect(state).toBeEnabled());
    fireEvent.change(state, { target: { value: STATE_ID } });
    const district = screen.getByLabelText('District');
    await waitFor(() => expect(district).toBeEnabled());
    // the districts request is for the chosen state
    expect(
      fetchImpl.mock.calls.some(([u]) =>
        String(u).includes(`/api/v1/districts?state_id=${STATE_ID}`),
      ),
    ).toBe(true);
    fireEvent.change(district, { target: { value: DISTRICT_ID } });
    const mandi = screen.getByRole('combobox', { name: 'Preferred mandi' });
    await waitFor(() => expect(mandi).toBeEnabled());
    fireEvent.change(mandi, { target: { value: 'Mandi A' } });
    fireEvent.keyDown(mandi, { key: 'Enter' });
    const addCrop = screen.getByRole('combobox', { name: 'Add a commodity' });
    await waitFor(() => expect(addCrop).toBeEnabled());
    for (const name of ['Alpha', 'Beta']) {
      fireEvent.change(addCrop, { target: { value: name } });
      fireEvent.keyDown(addCrop, { key: 'Enter' });
    }
    const save = screen.getByRole('button', { name: /save preferences/i });
    expect(save).toBeEnabled();
    expect(screen.getByText(/changes that are not saved/i)).toBeVisible();
    fireEvent.click(save);
    expect(await screen.findByText(/your preferences are saved/i)).toBeVisible();
    expect(saved).toEqual({
      state_id: STATE_ID,
      district_id: DISTRICT_ID,
      market_id: MARKET_ID,
      commodity_ids: [CROP_A, CROP_B],
    });
    expect(Object.keys(saved ?? {}).sort()).toEqual([
      'commodity_ids',
      'district_id',
      'market_id',
      'state_id',
    ]);
    const put = meCalls(fetchImpl).find(([, init]) => init.method === 'PUT');
    expect(authorizationOf(put?.[1])).toBe('Bearer token-initial');
    expect(screen.getByRole('button', { name: /save preferences/i })).toBeDisabled();
  });

  it('clears the district and mandi when the state changes, and sends nulls', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    let saved = null;
    const fetchImpl = apiWith((init) => {
      if (init.method === 'PUT') {
        saved = JSON.parse(String(init.body));
        return { body: profileBody(EMPTY_PROFILE) };
      }
      return { body: profileBody(SAVED_PROFILE) };
    });
    renderApp('/profile', { fetchImpl, auth: service });
    await waitFor(() => expect(screen.getByLabelText('State')).toHaveValue(STATE_ID));
    fireEvent.change(screen.getByLabelText('State'), { target: { value: STATES[1].id } });
    expect(screen.getByLabelText('District')).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Preferred mandi' })).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: /save preferences/i }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toMatchObject({ state_id: STATES[1].id, district_id: null, market_id: null });
  });

  it('removes a followed commodity and sends the shorter list', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    let saved = null;
    const fetchImpl = apiWith((init) => {
      if (init.method === 'PUT') {
        saved = JSON.parse(String(init.body));
        return { body: profileBody({ ...SAVED_PROFILE, commodities: [] }) };
      }
      return { body: profileBody(SAVED_PROFILE) };
    });
    renderApp('/profile', { fetchImpl, auth: service });
    fireEvent.click(await screen.findByRole('button', { name: `Remove ${COMMODITIES[0].name}` }));
    fireEvent.click(screen.getByRole('button', { name: /save preferences/i }));
    await waitFor(() => expect(saved).toMatchObject({ commodity_ids: [] }));
  });

  it('retries once with a refreshed token when the API says 401, then succeeds', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    const fetchImpl = apiWith((init) =>
      authorizationOf(init) === 'Bearer token-refreshed'
        ? { body: profileBody(SAVED_PROFILE) }
        : { status: 401, body: { error: { code: 'UNAUTHENTICATED' } } },
    );
    renderApp('/profile', { fetchImpl, auth: service });
    await waitFor(() => expect(screen.getByLabelText('State')).toHaveValue(STATE_ID));
    expect(service.getIdToken).toHaveBeenCalledWith(true);
    expect(meCalls(fetchImpl)).toHaveLength(2);
  });

  it('tells the farmer to sign in again when a refreshed token is refused too', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    renderApp('/profile', {
      fetchImpl: apiWith(() => ({ status: 401, body: {} })),
      auth: service,
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/sign-in has expired/i);
    expect(screen.queryByRole('button', { name: /save preferences/i })).not.toBeInTheDocument();
  });

  it('reports a failed save in plain words and keeps the edits', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    const fetchImpl = apiWith((init) =>
      init.method === 'PUT'
        ? { status: 503, body: { error: { code: 'DEPENDENCY_UNREACHABLE' } } }
        : { body: profileBody(SAVED_PROFILE) },
    );
    renderApp('/profile', { fetchImpl, auth: service });
    fireEvent.click(await screen.findByRole('button', { name: `Remove ${COMMODITIES[0].name}` }));
    fireEvent.click(screen.getByRole('button', { name: /save preferences/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be reached/i);
    expect(screen.getByText(/changes that are not saved/i)).toBeVisible();
    expect(screen.getByRole('button', { name: /save preferences/i })).toBeEnabled();
  });

  it('shows an error with a retry when the profile cannot be loaded', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    let calls = 0;
    const fetchImpl = apiWith(() =>
      (calls += 1) === 1 ? { status: 503, body: {} } : { body: profileBody(SAVED_PROFILE) },
    );
    renderApp('/profile', { fetchImpl, auth: service });
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByLabelText('State')).toHaveValue(STATE_ID));
  });

  it('signs out and returns to the sign-in panel', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    renderApp('/profile', {
      fetchImpl: apiWith(() => ({ body: profileBody(SAVED_PROFILE) })),
      auth: service,
    });
    fireEvent.click(await screen.findByRole('button', { name: /sign out/i }));
    expect(service.signOut).toHaveBeenCalled();
    expect(
      await screen.findByRole('heading', { name: /sign in with your mobile number/i }),
    ).toBeVisible();
    expect(screen.queryByText(/signed in as/i)).not.toBeInTheDocument();
  });

  it('caps the followed commodities at the limit the API enforces', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    const many = Array.from({ length: 20 }, (_, i) => ({ id: id(900 + i), name: `Crop ${i}` }));
    renderApp('/profile', {
      fetchImpl: apiWith(() => ({ body: profileBody({ ...SAVED_PROFILE, commodities: many }) })),
      auth: service,
    });
    const add = await screen.findByRole('combobox', { name: 'Add a commodity' });
    await waitFor(() => expect(add).toBeDisabled());
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(20);
  });
});

describe('when the API says "too many requests" (Milestone 13.3)', () => {
  it('tells the farmer to wait, keeps the edits, and does not sign them out', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    const fetchImpl = apiWith((init) =>
      init.method === 'PUT'
        ? { status: 429, body: { error: { code: 'RATE_LIMITED' } } }
        : { body: profileBody(SAVED_PROFILE) },
    );
    renderApp('/profile', { fetchImpl, auth: service });
    fireEvent.click(await screen.findByRole('button', { name: `Remove ${COMMODITIES[0].name}` }));
    fireEvent.click(screen.getByRole('button', { name: /save preferences/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/too many requests.*wait a moment/i);
    expect(screen.getByRole('button', { name: /save preferences/i })).toBeEnabled();
    expect(screen.getByText(/signed in as/i)).toBeVisible();
    expect(service.signOut).not.toHaveBeenCalled();
  });

  it('shows the same plain message when a public page is rate limited', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '30' },
        }),
    );
    renderApp('/commodities', { fetchImpl });
    expect(await screen.findAllByText(/too many requests right now/i)).not.toHaveLength(0);
  });
});
