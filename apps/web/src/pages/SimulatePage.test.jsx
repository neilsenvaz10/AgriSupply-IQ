import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockFetch } from '../test/historicalFixtures';
import { renderApp } from '../test/renderApp';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const POTATO_ID = id(50);
const TOMATO_ID = id(51);
const STATE_ID = id(11);
const DIST_ID = id(31);
const M1 = id(201);
const META = { data_status: 'historical_snapshot', is_live: false, notice: 'Historical only.' };

function baseHandlers(overrides = {}) {
  return {
    '/api/v1/commodities': () => ({
      body: {
        data: [
          {
            id: POTATO_ID,
            name: 'Potato',
            commodity_group: 'Vegetables',
            coverage: {
              mandi_daily: { observations: 500, first_date: '2023-06-06', last_date: '2026-12-23' },
              state_daily: { observations: 0, first_date: null, last_date: null },
              national_monthly: { observations: 0, first_date: null, last_date: null },
            },
          },
          {
            id: TOMATO_ID,
            name: 'Tomato',
            commodity_group: 'Vegetables',
            coverage: {
              mandi_daily: { observations: 200, first_date: '2023-06-06', last_date: '2025-06-11' },
              state_daily: { observations: 0, first_date: null, last_date: null },
              national_monthly: { observations: 0, first_date: null, last_date: null },
            },
          },
        ],
        pagination: { limit: 100, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/states': () => ({
      body: {
        data: [{ id: STATE_ID, name: 'STATE ONE', kind: 'state' }],
        pagination: { limit: 100, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/districts': () => ({
      body: {
        data: [{ id: DIST_ID, name: 'DIST ONE', state: { id: STATE_ID, name: 'STATE ONE' } }],
        pagination: { limit: 100, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/markets': () => ({
      body: {
        data: [
          {
            id: M1,
            name: 'Test Mandi',
            verification_status: 'unverified',
            district_status: 'resolved',
            state: { id: STATE_ID, name: 'STATE ONE' },
            district: { id: DIST_ID, name: 'DIST ONE' },
          },
        ],
        pagination: { limit: 100, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/forecasts/eligible-markets': () => ({
      body: {
        data: [
          {
            commodity: { id: POTATO_ID, name: 'Potato' },
            market: {
              id: M1,
              name: 'Test Mandi',
              verification_status: 'unverified',
              district_status: 'resolved',
              state: { id: STATE_ID, name: 'STATE ONE' },
              district: { id: DIST_ID, name: 'DIST ONE' },
            },
            eligibility: {
              observed_days: 400,
              coverage_ratio: 0.9,
              max_gap_days: 3,
              first_observed_date: '2025-10-01',
              last_observed_date: '2026-12-23',
              cutoff_date: '2026-12-23',
            },
            selected_model: 'rolling_7d_median',
          },
        ],
        pagination: { limit: 12, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/forecasts/mandi': () => ({
      body: {
        data: {
          status: 'available',
          commodity: { id: POTATO_ID, name: 'Potato' },
          market: {
            id: M1,
            name: 'Test Mandi',
            verification_status: 'unverified',
            district_status: 'resolved',
            state: { id: STATE_ID, name: 'STATE ONE' },
            district: { id: DIST_ID, name: 'DIST ONE' },
          },
          unit: {
            price_currency: 'INR',
            price_unit: 'quintal',
            unit_basis: 'assumed_from_documentation',
          },
          eligibility: {
            eligible: true,
            supported_commodity: true,
            observed_days: 400,
            coverage_ratio: 0.9,
            max_gap_days: 3,
          },
          actuals: {
            aggregation: 'daily_median_modal_price',
            first_observed_date: '2025-10-01',
            last_observed_date: '2026-12-23',
            observed_days_count: 400,
            series: [{ observed_date: '2026-12-23', modal_price: 2000, quote_count: 2 }],
          },
          forecast: {
            is_live_forecast: false,
            cutoff_date: '2026-12-23',
            points: [
              {
                horizon_days: 1,
                target_date: '2026-12-24',
                point_price: 2010,
                lower_price: 1920,
                upper_price: 2100,
                interval_half_width: 90,
              },
              {
                horizon_days: 3,
                target_date: '2026-12-26',
                point_price: 2040,
                lower_price: 1900,
                upper_price: 2180,
                interval_half_width: 140,
              },
              {
                horizon_days: 7,
                target_date: '2026-12-30',
                point_price: 2100,
                lower_price: 1950,
                upper_price: 2250,
                interval_half_width: 150,
              },
            ],
          },
          disclosures: ['Estimate only.'],
        },
        meta: META,
      },
    }),
    ...overrides,
  };
}

describe('SimulatePage (What-If Simulator MVP)', () => {
  it('defaults to Potato signed-out, keeps all cost fields blank, computes observed and forecast scenarios with disclaimers', async () => {
    const fetchImpl = mockFetch(baseHandlers());
    renderApp('/simulate', { fetchImpl });

    const commodity = await screen.findByLabelText('Commodity');
    const state = screen.getByLabelText('State filter');
    const district = screen.getByLabelText('District filter');
    await waitFor(() => {
      expect(commodity).toBeEnabled();
      expect(state).toBeEnabled();
    });
    expect(commodity).toHaveValue(POTATO_ID);
    expect(district).toBeDisabled();
    expect(screen.getByText('Choose a state first.')).toBeVisible();

    // All farmer-entered costs MUST start blank.
    expect(screen.getByLabelText(/Transport \(INR\/qtl\)/i)).toHaveValue(null);
    expect(screen.getByLabelText(/Handling \(INR\/qtl\)/i)).toHaveValue(null);
    expect(screen.getByLabelText(/Other fees \(INR\/qtl\)/i)).toHaveValue(null);

    // Quick-pick forecast-ready mandi.
    fireEvent.click(await screen.findByRole('button', { name: /Test Mandi \(DIST ONE\)/i }));
    expect((await screen.findAllByText(/Historical observed/i)).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/AI estimate — not guaranteed/i).length).toBeGreaterThanOrEqual(1);

    // Enter quantity 10 qtl + transport 100 + handling 20 + other 30 => net = 20000 - 1500 = ₹18,500
    fireEvent.change(screen.getByLabelText(/Harvest quantity/i), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText(/Transport \(INR\/qtl\)/i), {
      target: { value: '100' },
    });
    fireEvent.change(screen.getByLabelText(/Handling \(INR\/qtl\)/i), { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText(/Other fees \(INR\/qtl\)/i), {
      target: { value: '30' },
    });

    expect(await screen.findByText('₹18,500')).toBeVisible();
    expect(screen.getAllByText(/−₹1,500/).length).toBeGreaterThanOrEqual(1);

    // Switch to +7d point estimate (₹2,100) => gross 21,000 - 1,500 = ₹19,500
    fireEvent.click(screen.getByRole('radio', { name: /\+7d point estimate/i }));
    expect(await screen.findByText('₹19,500')).toBeVisible();
    // Result values must stay single-line on mobile (no wrapping like "19\nqtl").
    expect(screen.getAllByText('10 qtl')[0].className).toContain('whitespace-nowrap');
    expect(screen.getAllByText('10 qtl')[0].className).toContain('shrink-0');
    expect(screen.getAllByText(/not guaranteed/i).length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getByRole('button', { name: /run full multi-mandi optimization/i }),
    ).toBeDisabled();
  });

  it('shows observed prices only for unsupported forecast crops (Tomato) and handles missing baseline cleanly', async () => {
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/mandi': () => ({
          body: {
            data: {
              status: 'unavailable',
              commodity: { id: TOMATO_ID, name: 'Tomato' },
              market: {
                id: M1,
                name: 'Test Mandi',
                verification_status: 'unverified',
                district_status: 'resolved',
                state: { id: STATE_ID, name: 'STATE ONE' },
                district: { id: DIST_ID, name: 'DIST ONE' },
              },
              eligibility: { eligible: false, supported_commodity: false },
              actuals: {
                aggregation: 'daily_median_modal_price',
                first_observed_date: '2025-05-01',
                last_observed_date: '2025-06-11',
                observed_days_count: 10,
                series: [{ observed_date: '2025-06-11', modal_price: 1500, quote_count: 1 }],
              },
              forecast: null,
              disclosures: ['Tomato not supported.'],
            },
            meta: META,
          },
        }),
      }),
    );

    renderApp('/simulate', { fetchImpl });
    const commodity = await screen.findByLabelText('Commodity');
    await waitFor(() => expect(commodity).toBeEnabled());
    fireEvent.change(commodity, { target: { value: TOMATO_ID } });

    expect(await screen.findByText(/uses historical observed prices only/i)).toBeVisible();
    const mandiSelect = screen.getByLabelText('Mandi');
    await waitFor(() => expect(mandiSelect).toBeEnabled());
    fireEvent.change(mandiSelect, { target: { value: M1 } });

    expect((await screen.findAllByText(/₹1,500/)).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('radio', { name: /\+7d point estimate/i })).toBeNull();
  });

  it('shows stale warning for observed reports older than 60 days and SkeletonCard while loading', async () => {
    /** @type {() => void} */
    let releaseForecast = () => {};
    const pendingForecast = new Promise((resolve) => {
      releaseForecast = () =>
        resolve({
          body: {
            data: {
              status: 'unavailable',
              commodity: { id: POTATO_ID, name: 'Potato' },
              market: {
                id: M1,
                name: 'Test Mandi',
                verification_status: 'unverified',
                district_status: 'resolved',
                state: { id: STATE_ID, name: 'STATE ONE' },
                district: { id: DIST_ID, name: 'DIST ONE' },
              },
              eligibility: { eligible: false, supported_commodity: true },
              actuals: {
                aggregation: 'daily_median_modal_price',
                first_observed_date: '2024-01-01',
                last_observed_date: '2025-06-11',
                observed_days_count: 50,
                series: [{ observed_date: '2025-06-11', modal_price: 1200, quote_count: 1 }],
              },
              forecast: null,
              disclosures: [],
            },
            meta: META,
          },
        });
    });

    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/mandi': () => pendingForecast,
      }),
    );
    renderApp('/simulate', { fetchImpl });

    fireEvent.click(await screen.findByRole('button', { name: /Test Mandi \(DIST ONE\)/i }));
    expect(
      await screen.findByLabelText('Loading observed price and forecast eligibility'),
    ).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      releaseForecast();
    });
    expect(await screen.findByText(/Older report \(\d+ days old\):/i)).toBeVisible();
    expect(screen.getByText(/Current mandi prices may differ significantly/i)).toBeVisible();
  });

  it('handles forecast and eligible-market errors with working Retry controls', async () => {
    let eligibleCalls = 0;
    let forecastCalls = 0;
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/eligible-markets': () => {
          eligibleCalls += 1;
          if (eligibleCalls === 1) {
            return {
              status: 503,
              body: { error: { code: 'DEPENDENCY_UNREACHABLE', message: 'ML down' } },
            };
          }
          return baseHandlers()['/api/v1/forecasts/eligible-markets']();
        },
        '/api/v1/forecasts/mandi': () => {
          forecastCalls += 1;
          if (forecastCalls === 1) {
            return {
              status: 503,
              body: { error: { code: 'DEPENDENCY_UNREACHABLE', message: 'Forecast down' } },
            };
          }
          return baseHandlers()['/api/v1/forecasts/mandi']();
        },
      }),
    );

    renderApp('/simulate', { fetchImpl });

    const alertsAfterLoad = await screen.findAllByRole('alert');
    expect(alertsAfterLoad.length).toBeGreaterThanOrEqual(1);
    const retryButtons1 = screen.getAllByRole('button', { name: 'Retry' });
    fireEvent.click(retryButtons1[0]);
    fireEvent.click(await screen.findByRole('button', { name: /Test Mandi \(DIST ONE\)/i }));

    expect(await screen.findByRole('alert')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect((await screen.findAllByText(/Historical observed/i)).length).toBeGreaterThanOrEqual(1);
    expect(eligibleCalls).toBeGreaterThanOrEqual(2);
    expect(forecastCalls).toBeGreaterThanOrEqual(2);
  });

  it('handles missing observed baseline, invalid inputs, sliders, and Reset assumptions', async () => {
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/mandi': () => ({
          body: {
            data: {
              status: 'unavailable',
              commodity: { id: POTATO_ID, name: 'Potato' },
              market: {
                id: M1,
                name: 'Test Mandi',
                verification_status: 'unverified',
                district_status: 'resolved',
                state: { id: STATE_ID, name: 'STATE ONE' },
                district: { id: DIST_ID, name: 'DIST ONE' },
              },
              eligibility: { eligible: false, supported_commodity: true },
              actuals: { series: [] },
              forecast: null,
              disclosures: [],
            },
            meta: META,
          },
        }),
      }),
    );
    const { unmount } = renderApp('/simulate', { fetchImpl });
    fireEvent.click(await screen.findByRole('button', { name: /Test Mandi \(DIST ONE\)/i }));
    expect(await screen.findByText('No observed baseline price')).toBeVisible();
    expect(screen.getByText('Waiting for baseline price')).toBeVisible();
    unmount();

    // Valid baseline: verify validation errors, sliders, and Reset assumptions.
    renderApp('/simulate', { fetchImpl: mockFetch(baseHandlers()) });
    fireEvent.click(await screen.findByRole('button', { name: /Test Mandi \(DIST ONE\)/i }));
    expect((await screen.findAllByText(/Historical observed/i)).length).toBeGreaterThanOrEqual(1);

    fireEvent.change(screen.getByLabelText(/Harvest quantity/i), { target: { value: '-5' } });
    expect((await screen.findAllByText(/greater than 0/i)).length).toBeGreaterThanOrEqual(1);
    fireEvent.change(screen.getByLabelText(/Harvest quantity/i), { target: { value: '10' } });

    fireEvent.change(screen.getByLabelText(/Transport \(INR\/qtl\)/i), {
      target: { value: '-10' },
    });
    expect((await screen.findAllByText(/cannot be negative/i)).length).toBeGreaterThanOrEqual(1);
    fireEvent.change(screen.getByLabelText(/Handling \(INR\/qtl\)/i), {
      target: { value: '9999' },
    });
    expect((await screen.findAllByText(/at most ₹5,000\/qtl/i)).length).toBeGreaterThanOrEqual(1);
    fireEvent.change(screen.getByLabelText(/Transport \(INR\/qtl\)/i), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText(/Handling \(INR\/qtl\)/i), { target: { value: '' } });

    // Price shift +10% (₹2,200) and storage loss 5% (9.5 qtl) => ₹20,900
    fireEvent.change(screen.getByLabelText(/Hypothetical price shift/i), {
      target: { value: '10' },
    });
    fireEvent.change(screen.getByLabelText(/Hypothetical storage loss/i), {
      target: { value: '5' },
    });
    expect((await screen.findAllByText('₹20,900')).length).toBeGreaterThanOrEqual(1);

    // Reset assumptions restores baseline ₹20,000 and clears sliders/costs.
    fireEvent.click(screen.getByRole('button', { name: 'Reset assumptions' }));
    expect((await screen.findAllByText('₹20,000')).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText(/Hypothetical price shift/i)).toHaveValue('0');
    expect(screen.getByLabelText(/Hypothetical storage loss/i)).toHaveValue('0');
  });

  it('applies signed-in profile defaults, resets on sign-out, and isolates accounts sharing the same masked phone', async () => {
    /** @type {(u: { maskedPhone: string } | null) => void} */
    let emitUser = () => {};
    let currentToken = 'token-account-1';
    const fakeAuth = {
      subscribe(listener) {
        emitUser = listener;
        listener({ maskedPhone: '+91 •••••• 1234' });
        return () => {};
      },
      async sendCode() {},
      async confirmCode() {},
      resetChallenge() {},
      async signOut() {},
      async getIdToken() {
        return currentToken;
      },
    };

    const meCalls = [];
    const baseFetch = mockFetch(baseHandlers());
    const fetchImpl = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/me') {
        const auth = init?.headers?.get?.('Authorization') ?? init?.headers?.Authorization ?? '';
        meCalls.push(auth);
        if (auth === 'Bearer token-account-1') {
          return new Response(
            JSON.stringify({
              data: {
                state: { id: STATE_ID, name: 'STATE ONE' },
                district: { id: DIST_ID, name: 'DIST ONE' },
                market: { id: M1, name: 'Test Mandi' },
                commodities: [{ id: TOMATO_ID, name: 'Tomato' }],
                updated_at: null,
              },
              meta: META,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        // Account 2 shares the exact same maskedPhone suffix but has EMPTY preferences.
        return new Response(
          JSON.stringify({
            data: { state: null, district: null, market: null, commodities: [], updated_at: null },
            meta: META,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return baseFetch(input, init);
    };

    renderApp('/simulate', { fetchImpl, auth: fakeAuth });
    await waitFor(() => expect(screen.getByLabelText('Commodity')).toHaveValue(TOMATO_ID));
    expect(screen.getByLabelText('State filter')).toHaveValue(STATE_ID);
    await waitFor(() => expect(screen.getByLabelText('Mandi')).toHaveValue(M1));

    // Enter a quantity under Account 1 to confirm account switching clears local edits too.
    fireEvent.change(screen.getByLabelText(/Harvest quantity/i), { target: { value: '25' } });
    expect(screen.getByLabelText(/Harvest quantity/i)).toHaveValue(25);

    // Switch directly to Account 2 with the exact same maskedPhone.
    currentToken = 'token-account-2';
    await act(async () => {
      emitUser({ maskedPhone: '+91 •••••• 1234' });
    });
    await waitFor(() => expect(screen.getByLabelText('Commodity')).toHaveValue(POTATO_ID));
    expect(screen.getByLabelText('State filter')).toHaveValue('');
    expect(screen.getByLabelText(/Harvest quantity/i)).toHaveValue(null);

    // Sign out: defaults stay Potato + blank location and no new /me call is issued.
    const callsBeforeSignOut = meCalls.length;
    await act(async () => {
      emitUser(null);
    });
    await waitFor(() => expect(screen.getByLabelText('Commodity')).toHaveValue(POTATO_ID));
    expect(screen.getByLabelText('State filter')).toHaveValue('');
    expect(meCalls.length).toBe(callsBeforeSignOut);
  });

  it('sends zero /api/v1/me calls and zero Authorization headers when signed out', async () => {
    const seenAuth = [];
    const seenMe = [];
    const base = baseHandlers();
    const fetchImpl = async (url, init) => {
      const u = String(url);
      if (u.includes('/api/v1/me')) seenMe.push(u);
      const auth = init?.headers?.get?.('Authorization') ?? init?.headers?.Authorization;
      if (auth) seenAuth.push(auth);
      return mockFetch(base)(url, init);
    };
    renderApp('/simulate', { fetchImpl });
    const commodity = await screen.findByLabelText('Commodity');
    await waitFor(() => expect(commodity).toHaveValue(POTATO_ID));
    expect(seenMe).toEqual([]);
    expect(seenAuth).toEqual([]);
  });
});
