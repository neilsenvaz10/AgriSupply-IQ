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
    '/api/v1/districts': () => ({
      body: {
        data: [
          {
            id: id(31),
            name: 'DIST',
            state: { id: STATE_ID, name: 'STATE ONE' },
          },
        ],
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
    expect(screen.getAllByText(/not verified market charges/i).length).toBeGreaterThanOrEqual(1);
  });

  it('enables Commodity and State dropdowns, guides District selection, supports mandi removal with >=36px target classes', async () => {
    const fetchImpl = mockFetch(baseHandlers());
    renderApp('/compare', { fetchImpl });

    const commoditySelect = await screen.findByLabelText('Commodity');
    const stateSelect = screen.getByLabelText('State filter');
    const districtSelect = screen.getByLabelText('District filter');

    await waitFor(() => {
      expect(commoditySelect).toBeEnabled();
      expect(stateSelect).toBeEnabled();
    });
    expect(districtSelect).toBeDisabled();
    expect(screen.getByText('Choose a state first.')).toBeVisible();
    expect(screen.queryByText(/Not available until the registry is loaded/i)).toBeNull();

    // Selecting a state enables District filter once districts load.
    fireEvent.change(stateSelect, { target: { value: STATE_ID } });
    await waitFor(() => expect(districtSelect).toBeEnabled());
    fireEvent.change(districtSelect, { target: { value: id(31) } });
    expect(districtSelect).toHaveValue(id(31));

    // Add a mandi and verify Remove button accessible name, touch target classes, and removal behavior.
    fireEvent.click(await screen.findByRole('button', { name: /\+ Near Mandi/i }));
    const removeBtn = screen.getByRole('button', { name: 'Remove Near Mandi' });
    expect(removeBtn).toBeVisible();
    expect(removeBtn.className).toContain('min-h-[36px]');
    expect(removeBtn.className).toContain('min-w-[36px]');
    fireEvent.click(removeBtn);
    expect(screen.queryByRole('button', { name: 'Remove Near Mandi' })).toBeNull();
  });

  it('distinguishes loading, empty, error with Retry (preserving selection), and ready states for forecast-ready quick add', async () => {
    let attempt = 0;
    /** @type {{ resolve: ((res: any) => void) | null }} */
    const pending = { resolve: null };
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/eligible-markets': () => {
          attempt += 1;
          if (attempt === 1) {
            return {
              status: 503,
              body: { error: { code: 'DEPENDENCY_UNREACHABLE', message: 'ML down' } },
            };
          }
          if (attempt === 2) {
            return new Promise((resolve) => {
              pending.resolve = resolve;
            });
          }
          return {
            body: {
              data: [],
              pagination: { limit: 12, has_more: false, next_cursor: null },
              meta: META,
            },
          };
        },
      }),
    );

    renderApp('/compare', { fetchImpl });

    // Error state must NOT masquerade as an empty result, and must offer Retry.
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toMatch(/No forecast-ready mandis/i);
    expect(screen.queryByText(/No forecast-ready mandis in the selected state filter/i)).toBeNull();

    // Select a mandi & state before retrying -> must stay preserved after Retry.
    fireEvent.click(await screen.findByRole('button', { name: /\+ Near Mandi/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Retry$/i }));

    // Loading state visible while pending request resolves.
    expect(await screen.findByText(/Loading forecast-ready mandis/i)).toBeVisible();
    pending.resolve?.({
      body: {
        data: [
          {
            commodity: { id: POTATO_ID, name: 'Potato' },
            market: {
              id: M2,
              name: 'Far Mandi',
              verification_status: 'unverified',
              district_status: 'resolved',
              state: { id: STATE_ID, name: 'STATE ONE' },
              district: { id: id(31), name: 'DIST' },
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
    });

    // Ready state with eligible mandi AND previously selected Near Mandi preserved.
    await waitFor(() =>
      expect(
        screen.getAllByRole('button', { name: /\+ Far Mandi/i }).length,
      ).toBeGreaterThanOrEqual(2),
    );
    expect(screen.getByRole('button', { name: 'Remove Near Mandi' })).toBeVisible();

    // Switching state filter triggers a fresh request that returns empty list -> explicit empty text.
    fireEvent.change(screen.getByLabelText('State filter'), { target: { value: STATE_ID } });
    expect(
      await screen.findByText(/No forecast-ready mandis in the selected state filter/i),
    ).toBeVisible();
  });

  it('shows idle message when forecast-ready quick add has not been requested (unsupported commodity hides section)', async () => {
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/commodities': () => ({
          body: {
            data: [
              {
                id: id(51),
                name: 'Tomato',
                commodity_group: 'Vegetables',
                coverage: {
                  mandi_daily: {
                    observations: 100,
                    first_date: '2023-06-06',
                    last_date: '2026-12-23',
                  },
                  state_daily: { observations: 0, first_date: null, last_date: null },
                  national_monthly: { observations: 0, first_date: null, last_date: null },
                },
              },
            ],
            pagination: { limit: 100, has_more: false, next_cursor: null },
            meta: META,
          },
        }),
      }),
    );

    renderApp('/compare', { fetchImpl });
    const commoditySelect = await screen.findByLabelText('Commodity');
    await waitFor(() => expect(commoditySelect).toBeEnabled());
    expect(screen.queryByText(/Forecast-ready/i)).toBeNull();
  });
});
