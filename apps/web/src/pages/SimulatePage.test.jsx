import { fireEvent, screen, waitFor } from '@testing-library/react';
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
});
