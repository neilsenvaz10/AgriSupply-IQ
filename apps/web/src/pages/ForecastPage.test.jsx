import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createFakeAuth, SIGNED_IN } from '../test/fakeAuth';
import { renderApp } from '../test/renderApp';
import {
  COVERAGE,
  MARKETS,
  META,
  STATES,
  commodity,
  id,
  listBody,
  mockFetch,
} from '../test/historicalFixtures';

/**
 * SYNTHETIC tests for ForecastPage (Milestone 12.3). All IDs, prices, and names are synthetic
 * fixtures matching `GET /api/v1/forecasts/mandi`.
 */

const POTATO_ID = id(501);
const ONION_ID = id(503);
const TOMATO_ID = id(502); // a crop with mandi data that is NOT forecastable (unsupported)

const FORECAST_COMMODITIES = [
  commodity(502, 'Tomato', 'Vegetables', {
    mandi: { observations: 297894, first_date: '2023-06-06', last_date: '2025-06-11' },
  }),
  commodity(503, 'Onion', 'Vegetables', {
    mandi: { observations: 297894, first_date: '2023-06-06', last_date: '2026-12-22' },
  }),
  commodity(501, 'Potato', 'Vegetables', {
    mandi: { observations: 326924, first_date: '2023-06-06', last_date: '2025-06-11' },
  }),
];

function makeAvailableForecast(overrides = {}) {
  return {
    data: {
      status: 'available',
      reason: null,
      commodity: { id: POTATO_ID, name: 'Potato' },
      market: {
        id: MARKETS[0].id,
        name: MARKETS[0].name,
        state_name: MARKETS[0].state.name,
        verification_status: 'unverified',
        district_status: 'resolved',
      },
      unit: {
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
        unit_note:
          "Prices are assumed to be INR per quintal (unit_basis 'assumed_from_documentation').",
      },
      eligibility: {
        eligible: true,
        supported_commodity: true,
        unit_consistent: true,
        observed_days: 735,
        min_observed_days_required: 365,
        span_days: 737,
        coverage_ratio: 0.9973,
        min_coverage_ratio_required: 0.6,
        max_gap_days: 2,
        max_gap_days_allowed: 31,
        total_input_rows: 754,
        valid_rows: 754,
        excluded_non_positive_rows: 0,
        screened_unit_anomaly_rows: 0,
        reasons: [],
      },
      actuals: {
        aggregation: 'daily_median_modal_price',
        first_observed_date: '2023-06-06',
        last_observed_date: '2025-06-11',
        observed_days_count: 735,
        series: [
          { observed_date: '2025-06-09', modal_price: 1240, raw_row_count: 1 },
          { observed_date: '2025-06-10', modal_price: 1250, raw_row_count: 1 },
          { observed_date: '2025-06-11', modal_price: 1260, raw_row_count: 1 },
        ],
      },
      forecast: {
        cutoff_date: '2025-06-11',
        is_live_forecast: false,
        dataset_last_observed_date: '2025-06-11',
        selected_model: 'persistence',
        selection_reason: 'Selected persistence based on chronological backtest MAE.',
        model_version: 'm12.1-baseline-1.0.0',
        generated_at: '2026-12-21T06:00:00Z',
        interval_level: 0.8,
        interval_method: 'causal_empirical_conformal_residuals',
        points: [
          {
            horizon_days: 1,
            target_date: '2025-06-12',
            point_price: 1265,
            lower_price: 1225,
            upper_price: 1305,
            interval_half_width: 40,
            selected_model: 'persistence',
            backtest: {
              model_id: 'persistence',
              evaluated_count: 553,
              target_availability_pct: 99.6,
              mae: 19.24,
              rmse: 40.07,
              wape_pct: 1.03,
              pi80_evaluated_count: 523,
              pi80_coverage_pct: 86.0,
              pi80_mean_width: 69.37,
            },
          },
          {
            horizon_days: 3,
            target_date: '2025-06-14',
            point_price: 1270,
            lower_price: 1170,
            upper_price: 1370,
            interval_half_width: 100,
            selected_model: 'persistence',
            backtest: {
              model_id: 'persistence',
              evaluated_count: 551,
              target_availability_pct: 99.3,
              mae: 51.29,
              rmse: 81.26,
              wape_pct: 2.74,
              pi80_evaluated_count: 521,
              pi80_coverage_pct: 83.4,
              pi80_mean_width: 173.87,
            },
          },
          {
            horizon_days: 7,
            target_date: '2025-06-18',
            point_price: 1280,
            lower_price: 1080,
            upper_price: 1480,
            interval_half_width: 200,
            selected_model: 'persistence',
            backtest: {
              model_id: 'persistence',
              evaluated_count: 547,
              target_availability_pct: 98.5,
              mae: 96.27,
              rmse: 138.55,
              wape_pct: 5.13,
              pi80_evaluated_count: 517,
              pi80_coverage_pct: 82.0,
              pi80_mean_width: 349.75,
            },
          },
        ],
        backtest_summary: {
          warmup_days: 180,
          calibration_window: 180,
          horizons: [],
        },
      },
      disclosures: [
        'Projections are anchored to the historical cutoff date (2025-06-11), not live market feeds.',
        'Forecast intervals reflect causal 80% historical error bands, not guaranteed future selling prices.',
      ],
      ...overrides,
    },
    meta: {
      ...META,
      granularity: 'mandi_daily',
      endpoint: 'mandi_modal_forecast',
      filters: {
        commodity_id: POTATO_ID,
        market_id: MARKETS[0].id,
        horizons: [1, 3, 7],
        as_of_date: null,
        window_days: 90,
      },
    },
  };
}

function makeUnavailableForecast() {
  return {
    data: {
      status: 'unavailable',
      reason:
        'commodity_not_supported: forecasts currently cover eligible Potato, Onion and Wheat mandis only.; excessive_gap: maximum gap is 62 days (> 31 days allowed).',
      commodity: { id: TOMATO_ID, name: 'Tomato' },
      market: {
        id: MARKETS[1].id,
        name: MARKETS[1].name,
        state_name: MARKETS[1].state.name,
        verification_status: 'unverified',
        district_status: 'unresolved',
      },
      unit: {
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
        unit_note: 'Assumed INR/quintal.',
      },
      eligibility: {
        eligible: false,
        supported_commodity: false,
        unit_consistent: true,
        observed_days: 574,
        min_observed_days_required: 365,
        span_days: 737,
        coverage_ratio: 0.7788,
        min_coverage_ratio_required: 0.6,
        max_gap_days: 62,
        max_gap_days_allowed: 31,
        total_input_rows: 574,
        valid_rows: 574,
        excluded_non_positive_rows: 0,
        screened_unit_anomaly_rows: 0,
        reasons: [
          'commodity_not_supported: forecasts currently cover eligible Potato, Onion and Wheat mandis only.',
        ],
      },
      actuals: {
        aggregation: 'daily_median_modal_price',
        first_observed_date: '2023-06-06',
        last_observed_date: '2025-06-11',
        observed_days_count: 574,
        series: [
          { observed_date: '2025-06-10', modal_price: 2100, raw_row_count: 1 },
          { observed_date: '2025-06-11', modal_price: 2150, raw_row_count: 1 },
        ],
      },
      forecast: null,
      disclosures: ['Historical snapshot cutoff at 2025-06-11; not a live market price.'],
    },
    meta: {
      ...META,
      granularity: 'mandi_daily',
      endpoint: 'mandi_modal_forecast',
      filters: {
        commodity_id: TOMATO_ID,
        market_id: MARKETS[1].id,
        horizons: [1, 3, 7],
        as_of_date: null,
        window_days: 90,
      },
    },
  };
}

function baseHandlers(extra = {}) {
  const forecastCoverage = {
    ...COVERAGE,
    granularities: {
      ...COVERAGE.granularities,
      mandi_daily: {
        ...COVERAGE.granularities.mandi_daily,
        first_date: '2023-06-06',
        last_date: '2025-06-11',
      },
    },
  };
  return {
    '/api/v1/coverage': () => ({ body: { data: forecastCoverage, meta: META } }),
    '/api/v1/commodities': () => ({ body: listBody(FORECAST_COMMODITIES, { limit: 500 }) }),
    '/api/v1/states': () => ({ body: listBody(STATES, { limit: 100 }) }),
    '/api/v1/districts': () => ({
      body: listBody([
        {
          id: id(31),
          name: 'SYNTHETIC DISTRICT',
          lgd_code: '1',
          state: { id: STATES[0].id, name: STATES[0].name },
          reference_status: 'provisional-historical',
        },
      ]),
    }),
    '/api/v1/markets': () => ({ body: listBody(MARKETS, { limit: 50 }) }),
    '/api/v1/forecasts/eligible-markets': () => ({
      body: listBody(
        [
          {
            commodity: { id: POTATO_ID, name: 'Potato' },
            market: {
              id: MARKETS[0].id,
              name: MARKETS[0].name,
              state: { id: STATES[0].id, name: STATES[0].name },
              district: { id: id(31), name: 'SYNTHETIC DISTRICT' },
              verification_status: 'unverified',
              district_status: 'resolved',
            },
            eligibility: {
              observed_days: 735,
              coverage_ratio: 0.9973,
              max_gap_days: 2,
              first_observed_date: '2023-06-06',
              last_observed_date: '2025-06-11',
              cutoff_date: '2025-06-11',
            },
            selected_model: 'persistence',
          },
        ],
        {
          limit: 24,
          meta: {
            ...META,
            granularity: 'mandi_daily',
            endpoint: 'eligible_forecast_markets',
            candidate_states: [{ id: STATES[0].id, name: STATES[0].name }],
          },
        },
      ),
    }),
    ...extra,
  };
}

describe('ForecastPage (connected historical-cutoff forecasting)', () => {
  it('defaults to Potato, lets the user pick a market, displays actuals vs forecast + uncertainty band, and switches horizons', async () => {
    const requestedUrls = [];
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/mandi': (url) => {
          requestedUrls.push(url.toString());
          return { body: makeAvailableForecast() };
        },
      }),
    );

    renderApp('/forecast', { fetchImpl });

    // Empty state before choosing a mandi, with Potato defaulted.
    expect(await screen.findByText(/No mandi selected yet/i)).toBeVisible();
    const commoditySelect = screen.getByLabelText('Commodity');
    expect(commoditySelect).toHaveValue(POTATO_ID);
    expect(screen.getAllByText(/11 Jun 2025/i).length).toBeGreaterThan(0);

    // Choose a mandi to fetch the real forecast.
    const marketSelect = screen.getByLabelText('Market');
    fireEvent.change(marketSelect, { target: { value: MARKETS[0].id } });

    expect(
      await screen.findByRole('heading', { name: /Estimated 7-day modal price/i }),
    ).toBeVisible();
    const mainText = screen.getByRole('main').textContent ?? '';
    expect(mainText).toContain('₹1,280');
    expect(mainText).toContain('₹1,080 – ₹1,480');
    expect(mainText).toContain('₹1,260');
    expect(mainText).toContain('INR / quintal (assumed from documentation)');
    expect(mainText).toContain('Historical cutoff · not live');
    expect(mainText).toContain('not a guaranteed selling price');
    expect(mainText).toContain('₹96.27 (5.13%)');
    expect(mainText).toContain('82%');

    // Trajectory SVG renders solid actual line, dashed forecast line, and shaded error band polygon.
    const svg = document.querySelector('svg[viewBox="0 0 720 192"]');
    expect(svg).not.toBeNull();
    expect(svg?.querySelector('polygon')).not.toBeNull();
    expect(svg?.querySelector('path[stroke-dasharray="6 4"]')).not.toBeNull();
    expect(svg?.querySelector('path[stroke="#004c22"]')).not.toBeNull();

    // Switching horizon to 1-day updates the headline estimate without extra mock calls.
    const group = screen.getByRole('group', { name: 'Forecast horizon' });
    fireEvent.click(within(group).getByRole('radio', { name: /1-day/i }));
    expect(
      await screen.findByRole('heading', { name: /Estimated 1-day modal price/i }),
    ).toBeVisible();
    expect(screen.getByRole('main').textContent).toContain('₹1,265');
    expect(screen.getByRole('main').textContent).toContain('₹1,225 – ₹1,305');
    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls[0]).toContain(`commodity_id=${POTATO_ID}`);
    expect(requestedUrls[0]).toContain(`market_id=${MARKETS[0].id}`);
  });

  it('shows plain-language unavailable reasons and actuals-only chart for unsupported commodities/markets', async () => {
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/mandi': () => ({ body: makeUnavailableForecast() }),
      }),
    );

    renderApp('/forecast', { fetchImpl });

    await screen.findByText(/No mandi selected yet/i);
    fireEvent.change(screen.getByLabelText('Commodity'), { target: { value: TOMATO_ID } });
    fireEvent.change(screen.getByLabelText('Market'), { target: { value: MARKETS[1].id } });

    expect(
      await screen.findByRole('heading', {
        name: /Forecast unavailable for Tomato · Synthetic Mandi B/i,
      }),
    ).toBeVisible();
    const text = screen.getByRole('main').textContent ?? '';
    expect(text).toContain('Forecasts currently cover Potato, Onion and Wheat only');
    expect(text).toContain('commodity_not_supported');
    expect(text).toContain('Longest gap: 62d');
    // Actuals chart renders without any dashed forecast trajectory or polygon band.
    expect(
      screen.getByRole('heading', { name: /Recorded historical prices \(no forecast\)/i }),
    ).toBeVisible();
    const svg = document.querySelector('svg[viewBox="0 0 720 192"]');
    expect(svg?.querySelector('polygon')).toBeNull();
    expect(svg?.querySelector('path[stroke-dasharray="6 4"]')).toBeNull();
  });

  it('renders loading skeleton while pending and retryable error state on failure', async () => {
    let calls = 0;
    const base = mockFetch(baseHandlers());
    const fetchImpl = vi.fn(async (input, init) => {
      const url = new URL(String(input), 'http://api.test');
      if (url.pathname === '/api/v1/forecasts/mandi') {
        calls++;
        if (calls === 1) {
          return new Response(
            JSON.stringify({ error: { code: 'DEPENDENCY_TIMEOUT', message: 'Timed out' } }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify(makeAvailableForecast()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return base(input, init);
    });

    renderApp(`/forecast?commodity_id=${POTATO_ID}&market_id=${MARKETS[0].id}`, { fetchImpl });

    // Loading state appears first, then 503 error alert + Try again button.
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/problem|failed|rejected/i);
    const retry = within(alert).getByRole('button', { name: /try again/i });
    fireEvent.click(retry);

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /Estimated 7-day modal price/i })).toBeVisible(),
    );
    expect(calls).toBe(2);
  });

  it('filters markets when State changes and resets stale market selection', async () => {
    const marketQueries = [];
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/markets': (url) => {
          marketQueries.push(url.searchParams.get('state_id') ?? '');
          return { body: listBody(MARKETS, { limit: 50 }) };
        },
        '/api/v1/forecasts/mandi': () => ({ body: makeAvailableForecast() }),
      }),
    );

    renderApp(`/forecast?commodity_id=${POTATO_ID}&market_id=${MARKETS[0].id}`, { fetchImpl });
    await screen.findByRole('heading', { name: /Estimated 7-day modal price/i });

    fireEvent.change(screen.getByLabelText('State (optional filter)'), {
      target: { value: STATES[0].id },
    });

    await waitFor(() => expect(marketQueries).toContain(STATES[0].id));
    expect(screen.getByLabelText('Market')).toHaveValue('');
    expect(await screen.findByText(/No mandi selected yet/i)).toBeVisible();
  });

  it('shows the archive end (11 Jun 2025) and the OGD updates date (22 Dec 2026) and labels past target dates explicitly', async () => {
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/coverage': () => ({
          body: {
            data: {
              ...COVERAGE,
              freshness: {
                tier: 'fresh_api_updates',
                is_live: false,
                has_verified_api_updates: true,
                has_fresh_updates: true,
                stale_after_days: 7,
                historical_last_date: '2025-06-11',
                api_last_date: '2026-12-22',
                api_age_days: 0,
                last_api_import_at: '2026-12-22T11:40:52.230Z',
              },
              granularities: {
                ...COVERAGE.granularities,
                mandi_daily: {
                  ...COVERAGE.granularities.mandi_daily,
                  first_date: '2023-06-06',
                  last_date: '2026-12-22',
                },
              },
            },
            meta: META,
          },
        }),
        '/api/v1/forecasts/mandi': () => ({ body: makeAvailableForecast() }),
      }),
    );

    renderApp(`/forecast?commodity_id=${POTATO_ID}&market_id=${MARKETS[0].id}`, { fetchImpl });
    expect(
      await screen.findByRole('heading', { name: /Estimated 7-day modal price/i }),
    ).toBeVisible();
    const main = screen.getByRole('main').textContent ?? '';
    expect(main).toContain('Archive ends 11 Jun 2025');
    expect(main).toContain('OGD daily updates through 22 Dec 2026');
    expect(main).not.toContain('Isolated OGD batch');
    expect(main).toContain('Historical-cutoff estimate (+7d · 18 Jun 2025)');
    expect(main).toContain(
      'Past target date from historical cutoff — not a future or live prediction',
    );
    expect(main).toContain('Last continuous historical series: 6 Jun 2023 – 11 Jun 2025');
  });

  it('explains excessive_gap clearly for eligible crop with broken continuity and still lets farmers select a forecast-ready Potato mandi', async () => {
    const requestedUrls = [];
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/mandi': (url) => {
          requestedUrls.push(url.toString());
          if (url.searchParams.get('market_id') === MARKETS[1].id) {
            return {
              body: {
                ...makeUnavailableForecast(),
                data: {
                  ...makeUnavailableForecast().data,
                  reason: 'excessive_gap: maximum gap is 559 days (> 31 days allowed).',
                  commodity: { id: POTATO_ID, name: 'Potato' },
                  eligibility: {
                    ...makeUnavailableForecast().data.eligibility,
                    supported_commodity: true,
                    observed_days: 380,
                    max_gap_days: 559,
                    max_gap_days_allowed: 31,
                  },
                },
              },
            };
          }
          return { body: makeAvailableForecast() };
        },
      }),
    );

    renderApp(`/forecast?commodity_id=${POTATO_ID}&market_id=${MARKETS[1].id}`, { fetchImpl });
    expect(
      await screen.findByRole('heading', {
        name: /Forecast unavailable for Potato · Synthetic Mandi B/i,
      }),
    ).toBeVisible();
    expect(screen.getByRole('main').textContent).toMatch(
      /reporting gap of 559 days.*31-day maximum/i,
    );

    const readyCard = screen
      .getByRole('heading', {
        name: /Forecast-ready Potato mandis/i,
      })
      .closest('section');
    const selectReadyBtn = await within(/** @type {HTMLElement} */ (readyCard)).findByRole(
      'button',
      { name: /Synthetic Mandi A/i },
    );
    fireEvent.click(selectReadyBtn);

    expect(
      await screen.findByRole('heading', { name: /Estimated 7-day modal price/i }),
    ).toBeVisible();
    expect(requestedUrls.at(-1)).toContain(`market_id=${MARKETS[0].id}`);
  });

  it('applies signed-in saved location defaults on /forecast and supports District filtering', async () => {
    const { service, emit } = createFakeAuth({ user: SIGNED_IN });
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/me': () => ({
          body: {
            data: {
              state: { id: STATES[0].id, name: STATES[0].name },
              district: { id: id(31), name: 'SYNTHETIC DISTRICT' },
              market: { id: MARKETS[0].id, name: MARKETS[0].name },
              commodities: [{ id: POTATO_ID, name: 'Potato' }],
              updated_at: '2026-12-23T10:00:00.000Z',
            },
            meta: { notice: 'Your saved preferences.' },
          },
        }),
        '/api/v1/forecasts/mandi': () => ({ body: makeAvailableForecast() }),
      }),
    );

    renderApp('/forecast', { fetchImpl, auth: service });
    expect(await screen.findByText(/Saved farmer preferences applied/i)).toBeVisible();
    expect(
      await screen.findByRole('heading', { name: /Estimated 7-day modal price/i }),
    ).toBeVisible();
    expect(screen.getByLabelText('State (optional filter)')).toHaveValue(STATES[0].id);
    await waitFor(() =>
      expect(screen.getByLabelText('District (optional filter)')).toHaveValue(id(31)),
    );
    expect(screen.getByLabelText('Market')).toHaveValue(MARKETS[0].id);

    // Signing out clears saved defaults immediately.
    emit(null);
    await waitFor(() => expect(screen.getByLabelText('State (optional filter)')).toHaveValue(''));
    expect(screen.getByLabelText('Market')).toHaveValue('');
    expect(await screen.findByText(/No mandi selected yet/i)).toBeVisible();
  });

  it('displays active forecast regime and discloses separated recent updates clearly', async () => {
    const separatedForecast = makeAvailableForecast();
    separatedForecast.data.forecast.regime = 'historical';
    separatedForecast.data.forecast.dataset_last_observed_date = '2026-12-22';
    separatedForecast.data.forecast.separated_recent_observed_days = 1;

    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/mandi': () => ({ body: separatedForecast }),
      }),
    );

    renderApp('/forecast', { fetchImpl });
    await screen.findByText(/No mandi selected yet/i);
    fireEvent.change(screen.getByLabelText('Market'), { target: { value: MARKETS[0].id } });
    expect(
      await screen.findByRole('heading', { name: /Estimated 7-day modal price/i }),
    ).toBeVisible();
    expect(screen.getByRole('main').textContent).toContain(
      'Isolated recent updates (1d through 22 Dec 2026) held separately',
    );
  });

  it('shows multi-quote count and >20% intraday dispersion badge on the latest observed actual', async () => {
    const dispersed = makeAvailableForecast();
    dispersed.data.actuals.series = [
      {
        observed_date: '2025-06-11',
        modal_price: 1740,
        raw_row_count: 2,
        min_price: 1180,
        max_price: 2300,
        spread_pct: 80.65,
        high_intraday_dispersion: true,
      },
    ];

    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/mandi': () => ({ body: dispersed }),
      }),
    );

    renderApp('/forecast', { fetchImpl });
    await screen.findByText(/No mandi selected yet/i);
    fireEvent.change(screen.getByLabelText('Market'), { target: { value: MARKETS[0].id } });
    expect(await screen.findByText(/Historical daily median \(2 quotes\)/i)).toBeVisible();
    expect(screen.getByText(/Multiple lots \(>20% spread: ₹1,180–₹2,300\)/i)).toBeVisible();
  });

  it("defaults to the farmer's first saved forecastable crop and labels which crops can be forecast", async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/me': () => ({
          body: {
            data: {
              state: null,
              district: null,
              market: null,
              commodities: [
                { id: TOMATO_ID, name: 'Tomato' },
                { id: ONION_ID, name: 'Onion' },
              ],
              updated_at: '2026-12-23T10:00:00.000Z',
            },
            meta: { notice: 'Your saved preferences.' },
          },
        }),
      }),
    );

    renderApp('/forecast', { fetchImpl, auth: service });
    await waitFor(() => expect(screen.getByLabelText('Commodity')).toHaveValue(ONION_ID));
    const optionLabels = Array.from(
      screen.getByLabelText('Commodity').querySelectorAll('option'),
    ).map((o) => o.textContent);
    expect(optionLabels).toContain('Onion (forecast-ready markets available)');
    expect(optionLabels).toContain('Potato (forecast-ready markets available)');
    expect(optionLabels).toContain('Tomato (forecast not available yet)');
    expect(screen.getByText(/Potato, Onion & Wheat · 1, 3 & 7 days/i)).toBeVisible();
    // A forecastable saved crop means no "cannot be forecast yet" hint is shown.
    expect(screen.queryByText(/cannot be forecast yet/i)).toBeNull();
  });

  it('tells a farmer whose only saved crop cannot be forecast, and keeps Potato as the default', async () => {
    const { service } = createFakeAuth({ user: SIGNED_IN });
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/me': () => ({
          body: {
            data: {
              state: null,
              district: null,
              market: null,
              commodities: [{ id: TOMATO_ID, name: 'Tomato' }],
              updated_at: '2026-12-23T10:00:00.000Z',
            },
            meta: { notice: 'Your saved preferences.' },
          },
        }),
      }),
    );

    renderApp('/forecast', { fetchImpl, auth: service });
    expect(
      await screen.findByText(/Your saved crop \(Tomato\) cannot be forecast yet/i),
    ).toBeVisible();
    expect(screen.getByLabelText('Commodity')).toHaveValue(POTATO_ID);
  });

  it('lists forecast-ready mandis for the SELECTED crop and keeps that crop when a mandi is chosen', async () => {
    const directoryRequests = [];
    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/eligible-markets': (url) => {
          const cropId = url.searchParams.get('commodity_id');
          directoryRequests.push(cropId);
          const crop =
            cropId === ONION_ID
              ? { id: ONION_ID, name: 'Onion' }
              : { id: POTATO_ID, name: 'Potato' };
          return {
            body: listBody(
              [
                {
                  commodity: crop,
                  market: {
                    id: MARKETS[0].id,
                    name: MARKETS[0].name,
                    state: { id: STATES[0].id, name: STATES[0].name },
                    district: { id: id(31), name: 'SYNTHETIC DISTRICT' },
                    verification_status: 'unverified',
                    district_status: 'resolved',
                  },
                  eligibility: {
                    observed_days: 735,
                    coverage_ratio: 0.9973,
                    max_gap_days: 2,
                    first_observed_date: '2023-06-06',
                    last_observed_date: '2025-06-11',
                    cutoff_date: '2025-06-11',
                  },
                  selected_model: 'persistence',
                },
              ],
              { limit: 24, meta: { ...META, candidate_states: [] } },
            ),
          };
        },
        '/api/v1/forecasts/mandi': () => ({ body: makeAvailableForecast() }),
      }),
    );

    renderApp(`/forecast?commodity_id=${ONION_ID}`, { fetchImpl });
    expect(
      await screen.findByRole('heading', { name: /Forecast-ready Onion mandis/i }),
    ).toBeVisible();
    // Never a request without a crop: the API would answer with Potato.
    expect(directoryRequests.length).toBeGreaterThan(0);
    expect(directoryRequests.every((c) => c === ONION_ID)).toBe(true);

    fireEvent.click(await screen.findByRole('button', { name: new RegExp(MARKETS[0].name) }));
    await waitFor(() => expect(screen.getByLabelText('Market')).toHaveValue(MARKETS[0].id));
    // Choosing a mandi from the Onion directory must not flip the crop back to Potato.
    expect(screen.getByLabelText('Commodity')).toHaveValue(ONION_ID);
    expect(screen.getByRole('heading', { name: /Forecast-ready Onion mandis/i })).toBeVisible();

    fireEvent.change(screen.getByLabelText('Commodity'), { target: { value: POTATO_ID } });
    expect(
      await screen.findByRole('heading', { name: /Forecast-ready Potato mandis/i }),
    ).toBeVisible();
    await waitFor(() => expect(directoryRequests).toContain(POTATO_ID));
  });

  it('rounds forecast point, 80% uncertainty range, and half-width to whole INR while keeping actuals and disclosures intact', async () => {
    const body = makeAvailableForecast();
    body.data.actuals.series[body.data.actuals.series.length - 1].modal_price = 1525.5;
    const pt7 = body.data.forecast.points.find((p) => p.horizon_days === 7);
    if (!pt7) throw new Error('Expected 7-day forecast point in fixture');
    pt7.point_price = 1530.5;
    pt7.lower_price = 1412.25;
    pt7.upper_price = 1648.75;
    pt7.interval_half_width = 118.25;

    const fetchImpl = mockFetch(
      baseHandlers({
        '/api/v1/forecasts/mandi': () => ({ body }),
      }),
    );

    renderApp(`/forecast?commodity_id=${POTATO_ID}&market_id=${MARKETS[0].id}`, { fetchImpl });
    expect(
      await screen.findByRole('heading', { name: /Estimated 7-day modal price/i }),
    ).toBeVisible();
    expect(screen.getByText('₹1,531')).toBeVisible();
    expect(screen.getByText('₹1,412 – ₹1,649')).toBeVisible();
    expect(screen.getByText(/±₹118 historical error band/i)).toBeVisible();
    // Observed historical daily median retains exact decimal precision.
    expect(screen.getByText('₹1,525.5')).toBeVisible();
  });
});
