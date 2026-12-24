import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockFetch } from '../test/historicalFixtures';
import { renderApp } from '../test/renderApp';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const POTATO_ID = id(50);
const STATE_ID = id(11);
const M1 = id(201);
const M2 = id(202);
const M3 = id(203);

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
    '/api/v1/markets': () => ({
      body: {
        data: [
          {
            id: M1,
            name: 'Near Mandi',
            verification_status: 'unverified',
            district_status: 'resolved',
            state: { id: STATE_ID, name: 'STATE ONE' },
            district: { id: id(31), name: 'DIST' },
          },
          {
            id: M2,
            name: 'Far Mandi',
            verification_status: 'unverified',
            district_status: 'resolved',
            state: { id: STATE_ID, name: 'STATE ONE' },
            district: { id: id(31), name: 'DIST' },
          },
          {
            id: M3,
            name: 'No Price Mandi',
            verification_status: 'unverified',
            district_status: 'resolved',
            state: { id: STATE_ID, name: 'STATE ONE' },
            district: { id: id(31), name: 'DIST' },
          },
        ],
        pagination: { limit: 100, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/forecasts/eligible-markets': () => ({
      body: {
        data: [],
        pagination: { limit: 12, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/mandi-prices/compare': () => ({
      body: {
        data: {
          commodity: { id: POTATO_ID, name: 'Potato' },
          comparison: {
            requested_market_count: 3,
            priced_market_count: 2,
            unit_compatible: true,
            mixed_units: false,
            oldest_observed_date: '2026-10-01',
            newest_observed_date: '2026-12-23',
            date_span_days: 83,
            dates_differ_over_3d: true,
            price_spread_inr: 150,
            price_spread_pct: 7.89,
          },
          markets: [
            {
              market: {
                id: M1,
                name: 'Near Mandi',
                verification_status: 'unverified',
                district_status: 'resolved',
                state: { id: STATE_ID, name: 'STATE ONE' },
                district: { id: id(31), name: 'DIST' },
              },
              latest_price: {
                observed_date: '2026-10-01',
                representative_modal_price: 1900,
                min_price: 1850,
                max_price: 1950,
                quote_count: 1,
                spread_pct: 0,
                high_intraday_dispersion: false,
                price_currency: 'INR',
                price_unit: 'quintal',
                unit_basis: 'assumed_from_documentation',
                days_behind_newest: 83,
                stale_over_60d: true,
                source_code: 'archive',
                is_historical_snapshot: true,
              },
            },
            {
              market: {
                id: M2,
                name: 'Far Mandi',
                verification_status: 'unverified',
                district_status: 'resolved',
                state: { id: STATE_ID, name: 'STATE ONE' },
                district: { id: id(31), name: 'DIST' },
              },
              latest_price: {
                observed_date: '2026-12-23',
                representative_modal_price: 2050,
                min_price: 1700,
                max_price: 2400,
                quote_count: 3,
                spread_pct: 41.18,
                high_intraday_dispersion: true,
                price_currency: 'INR',
                price_unit: 'quintal',
                unit_basis: 'assumed_from_documentation',
                days_behind_newest: 0,
                stale_over_60d: false,
                source_code: 'ogd_mandi_daily_prices_api',
                is_historical_snapshot: false,
              },
            },
            {
              market: {
                id: M3,
                name: 'No Price Mandi',
                verification_status: 'unverified',
                district_status: 'resolved',
                state: { id: STATE_ID, name: 'STATE ONE' },
                district: { id: id(31), name: 'DIST' },
              },
              latest_price: null,
            },
          ],
        },
        meta: {
          ...META,
          endpoint: 'compare_mandis',
          freshness: {
            tier: 'fresh_api_updates',
            is_live: false,
            has_verified_api_updates: true,
            has_fresh_updates: true,
          },
        },
      },
    }),
    '/api/v1/forecasts/mandi': () => ({
      body: {
        data: {
          status: 'available',
          commodity: { id: POTATO_ID, name: 'Potato' },
          market: { id: M2, name: 'Far Mandi' },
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
            series: [{ observed_date: '2026-12-23', modal_price: 2050 }],
          },
          forecast: {
            is_live_forecast: false,
            cutoff_date: '2026-12-23',
            points: [
              {
                horizon_days: 7,
                target_date: '2026-12-30',
                point_price: 2080.5,
                lower_price: 1920.25,
                upper_price: 2240.75,
                interval_half_width: 160.25,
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

describe('ComparePage (Milestone 14.4)', () => {
  it('compares selected mandis, flags >3d mismatch, >60d stale, >20% spread, missing price, farmer costs, and separate whole-INR forecasts', async () => {
    const fetchImpl = mockFetch(baseHandlers());
    renderApp('/compare', { fetchImpl });

    // Select 3 mandis from directory buttons.
    fireEvent.click(await screen.findByRole('button', { name: /\+ Near Mandi/i }));
    fireEvent.click(screen.getByRole('button', { name: /\+ Far Mandi/i }));
    fireEvent.click(screen.getByRole('button', { name: /\+ No Price Mandi/i }));

    expect(
      await screen.findByText(/These prices are from different reporting days/i),
    ).toBeVisible();
    expect(screen.getAllByText(/Over 60 days old/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/>20% spread \(41\.18%\)/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/No recent price/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Gross spread: ₹150 \(7\.89%\)/i)).toBeVisible();

    // Enter farmer transport costs and sort by net.
    fireEvent.change(screen.getByLabelText('Transport cost for Far Mandi'), {
      target: { value: '300' },
    });
    fireEvent.change(screen.getByLabelText('Transport cost for Near Mandi'), {
      target: { value: '20' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /After entered costs/i }));

    const table = screen.getByRole('table');
    const firstRow = within(table).getAllByRole('row')[1];
    expect(firstRow.textContent).toContain('Near Mandi');
    expect(firstRow.textContent).toContain('₹1,880');

    // Toggle separate forecasts -> whole-INR range shown with "not guaranteed".
    fireEvent.click(screen.getByLabelText(/Show separate forecast estimates/i));
    await waitFor(() => expect(screen.getAllByText(/₹2,081/).length).toBeGreaterThanOrEqual(1));
    expect(screen.getAllByText(/80% band ₹1,920 – ₹2,241/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/not guaranteed/i).length).toBeGreaterThanOrEqual(1);
  });
});
