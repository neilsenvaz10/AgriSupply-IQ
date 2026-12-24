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
const M2 = id(202);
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
        data: [{ id: STATE_ID, name: 'TELANGANA', kind: 'state' }],
        pagination: { limit: 100, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/districts': () => ({
      body: {
        data: [{ id: DIST_ID, name: 'HYDERABAD', state: { id: STATE_ID, name: 'TELANGANA' } }],
        pagination: { limit: 100, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/markets': () => ({
      body: {
        data: [
          {
            id: M1,
            name: 'Bowenpally',
            verification_status: 'unverified',
            district_status: 'resolved',
            state: { id: STATE_ID, name: 'TELANGANA' },
            district: { id: DIST_ID, name: 'HYDERABAD' },
          },
          {
            id: M2,
            name: 'Gudimalkapur',
            verification_status: 'unverified',
            district_status: 'resolved',
            state: { id: STATE_ID, name: 'TELANGANA' },
            district: { id: DIST_ID, name: 'HYDERABAD' },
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
              name: 'Bowenpally',
              verification_status: 'unverified',
              district_status: 'resolved',
              state: { id: STATE_ID, name: 'TELANGANA' },
              district: { id: DIST_ID, name: 'HYDERABAD' },
            },
            eligibility: {
              observed_days: 600,
              coverage_ratio: 0.9,
              max_gap_days: 5,
              first_observed_date: '2023-06-06',
              last_observed_date: '2026-12-23',
              cutoff_date: '2026-12-23',
            },
            selected_model: 'rolling_7d_median',
          },
          {
            commodity: { id: POTATO_ID, name: 'Potato' },
            market: {
              id: M2,
              name: 'Gudimalkapur',
              verification_status: 'unverified',
              district_status: 'resolved',
              state: { id: STATE_ID, name: 'TELANGANA' },
              district: { id: DIST_ID, name: 'HYDERABAD' },
            },
            eligibility: {
              observed_days: 500,
              coverage_ratio: 0.85,
              max_gap_days: 6,
              first_observed_date: '2023-06-06',
              last_observed_date: '2026-12-23',
              cutoff_date: '2026-12-23',
            },
            selected_model: 'persistence',
          },
        ],
        pagination: { limit: 12, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/mandi-prices/compare': () => ({
      body: {
        data: {
          commodity: { id: POTATO_ID, name: 'Potato' },
          markets: [
            {
              market: {
                id: M1,
                name: 'Bowenpally',
                verification_status: 'unverified',
                district_status: 'resolved',
                state: { id: STATE_ID, name: 'TELANGANA' },
                district: { id: DIST_ID, name: 'HYDERABAD' },
              },
              latest_price: {
                representative_modal_price: 2000,
                observed_date: '2026-12-23',
                quote_count: 3,
                spread_pct: 10,
                high_intraday_dispersion: false,
              },
            },
            {
              market: {
                id: M2,
                name: 'Gudimalkapur',
                verification_status: 'unverified',
                district_status: 'resolved',
                state: { id: STATE_ID, name: 'TELANGANA' },
                district: { id: DIST_ID, name: 'HYDERABAD' },
              },
              latest_price: {
                representative_modal_price: 1600,
                observed_date: '2026-12-20',
                quote_count: 2,
                spread_pct: 25,
                high_intraday_dispersion: true,
              },
            },
          ],
        },
        meta: META,
      },
    }),
    '/api/v1/forecasts/mandi': (url) => {
      const mid = url.searchParams.get('market_id');
      if (mid === M1) {
        return {
          body: {
            data: {
              status: 'available',
              commodity: { id: POTATO_ID, name: 'Potato' },
              market: { id: M1, name: 'Bowenpally' },
              eligibility: { eligible: true, supported_commodity: true },
              actuals: { series: [{ observed_date: '2026-12-23', modal_price: 2000 }] },
              forecast: {
                is_live_forecast: false,
                cutoff_date: '2026-12-23',
                points: [
                  {
                    horizon_days: 7,
                    target_date: '2026-12-30',
                    point_price: 2200,
                    lower_price: 2050,
                    upper_price: 2350,
                  },
                ],
              },
              disclosures: [],
            },
            meta: META,
          },
        };
      }
      return {
        body: {
          data: {
            status: 'unavailable',
            commodity: { id: POTATO_ID, name: 'Potato' },
            market: { id: M2, name: 'Gudimalkapur' },
            eligibility: { eligible: false, supported_commodity: true },
            actuals: { series: [{ observed_date: '2026-12-20', modal_price: 1600 }] },
            forecast: null,
            disclosures: [],
          },
          meta: META,
        },
      };
    },
    ...overrides,
  };
}

describe('AllocatePage (Harvest Allocation MVP)', () => {
  it('allocates across 2 quick-picked mandis, keeps costs blank, supports strategies, sliders, AI forecast fallback, and keeps gate passes disabled', async () => {
    renderApp('/allocate', { fetchImpl: mockFetch(baseHandlers()) });

    const commodity = await screen.findByLabelText('Commodity');
    await waitFor(() => expect(commodity).toBeEnabled());
    expect(commodity).toHaveValue(POTATO_ID);
    expect(screen.getByLabelText('District filter')).toBeDisabled();
    expect(screen.getByText('Choose a state first.')).toBeVisible();

    // Quick-pick both forecast-ready mandis.
    fireEvent.click(await screen.findByRole('button', { name: /\+ Bowenpally/i }));
    fireEvent.click(screen.getByRole('button', { name: /\+ Gudimalkapur/i }));

    // Enter total quantity 20 qtl.
    fireEvent.change(screen.getByLabelText(/Total harvest \(quintals\)/i), {
      target: { value: '20' },
    });

    // Costs start blank (wait for compare response to mount mandi cards).
    expect(await screen.findByLabelText('Bowenpally transport cost (INR/qtl)')).toHaveValue(null);
    expect(screen.getByLabelText('Gudimalkapur handling cost (INR/qtl)')).toHaveValue(null);

    // Balanced strategy: spread-dampened split (Bowenpally 2000/1.05 vs Gudimalkapur 1600/1.125 => 57% / 43%).
    expect((await screen.findAllByText('57%')).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('43%').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('11.4 qtl').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('8.6 qtl').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/high >20%/i)).toBeVisible();

    // Switch to Aggressive => 100% Bowenpally (₹40,000).
    fireEvent.click(screen.getByRole('radio', { name: /aggressive/i }));
    expect((await screen.findAllByText('100%')).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('₹40,000').length).toBeGreaterThanOrEqual(1);

    // Enter Bowenpally transport = ₹500/qtl => net ₹1,500 vs Gudimalkapur ₹1,600 => switches to Gudimalkapur!
    fireEvent.change(screen.getByLabelText('Bowenpally transport cost (INR/qtl)'), {
      target: { value: '500' },
    });
    expect(await screen.findByText(/Best single: Gudimalkapur/i)).toBeVisible();

    // Drag slider for Bowenpally to 40% => manual mode with Reset button.
    fireEvent.change(screen.getByLabelText(/Adjust allocation share for Bowenpally/i), {
      target: { value: '40' },
    });
    expect(await screen.findByRole('button', { name: 'Reset to suggested split' })).toBeVisible();
    expect(screen.getAllByText('40%').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('60%').length).toBeGreaterThanOrEqual(1);

    // Switch price basis to +7d AI estimate: Bowenpally uses AI forecast, Gudimalkapur falls back!
    fireEvent.click(screen.getByRole('radio', { name: /\+7d AI est\./i }));
    expect(
      await screen.findByText(/No eligible AI forecast for this mandi\/horizon/i),
    ).toBeVisible();
    expect(screen.getAllByText(/AI estimate — not guaranteed/i).length).toBeGreaterThanOrEqual(1);

    // Gate pass button remains disabled.
    expect(screen.getByRole('button', { name: /accept and generate gate passes/i })).toBeDisabled();
  });

  it('handles compare API errors with Retry and keeps signed-out browsing free of /api/v1/me', async () => {
    let calls = 0;
    const seenMe = [];
    const seenAuth = [];
    const base = mockFetch(
      baseHandlers({
        '/api/v1/mandi-prices/compare': () => {
          calls += 1;
          if (calls === 1) {
            return {
              status: 503,
              body: { error: { code: 'DEPENDENCY_UNREACHABLE', message: 'DB busy' } },
            };
          }
          return baseHandlers()['/api/v1/mandi-prices/compare']();
        },
      }),
    );
    const fetchImpl = async (input, init) => {
      const u = String(input);
      if (u.includes('/api/v1/me')) seenMe.push(u);
      const auth = init?.headers?.get?.('Authorization') ?? init?.headers?.Authorization;
      if (auth) seenAuth.push(auth);
      return base(input, init);
    };

    renderApp('/allocate', { fetchImpl });
    fireEvent.click(await screen.findByRole('button', { name: /\+ Bowenpally/i }));
    fireEvent.click(screen.getByRole('button', { name: /\+ Gudimalkapur/i }));

    expect(await screen.findByRole('alert')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect((await screen.findAllByText('57%')).length).toBeGreaterThanOrEqual(1);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(seenMe).toEqual([]);
    expect(seenAuth).toEqual([]);
  });

  it('isolates saved farmer profile defaults across sign-in, account switch, and sign-out', async () => {
    /** @type {(u: { maskedPhone: string } | null) => void} */
    let emitUser = () => {};
    let token = 'tok-1';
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
        return token;
      },
    };
    const base = mockFetch(baseHandlers());
    const fetchImpl = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/me') {
        const auth = init?.headers?.Authorization ?? '';
        const data =
          auth === 'Bearer tok-1'
            ? {
                state: { id: STATE_ID, name: 'TELANGANA' },
                district: { id: DIST_ID, name: 'HYDERABAD' },
                market: null,
                commodities: [{ id: TOMATO_ID, name: 'Tomato' }],
                updated_at: null,
              }
            : { state: null, district: null, market: null, commodities: [], updated_at: null };
        return new Response(JSON.stringify({ data, meta: META }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return base(input, init);
    };

    renderApp('/allocate', { fetchImpl, auth: fakeAuth });
    await waitFor(() => expect(screen.getByLabelText('Commodity')).toHaveValue(TOMATO_ID));
    expect(screen.getByLabelText('State filter')).toHaveValue(STATE_ID);

    token = 'tok-2';
    await act(async () => {
      emitUser({ maskedPhone: '+91 •••••• 1234' });
    });
    await waitFor(() => expect(screen.getByLabelText('Commodity')).toHaveValue(POTATO_ID));
    expect(screen.getByLabelText('State filter')).toHaveValue('');

    await act(async () => {
      emitUser(null);
    });
    await waitFor(() => expect(screen.getByLabelText('Commodity')).toHaveValue(POTATO_ID));
  });
});
