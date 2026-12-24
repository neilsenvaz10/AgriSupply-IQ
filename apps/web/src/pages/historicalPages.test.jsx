import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NAV_ITEMS } from '../app/navigation';
import { createFakeAuth, SIGNED_IN } from '../test/fakeAuth';
import {
  COMMODITIES,
  COVERAGE,
  MARKETS,
  META,
  commodity,
  healthyHandlers,
  id,
  listBody,
  market,
  mockFetch,
  observation,
  summaryBody,
} from '../test/historicalFixtures';
import { must, up } from '../test/must';
import { renderApp } from '../test/renderApp';

/**
 * Screens that read the historical market API, driven by a mocked fetch serving SYNTHETIC fixtures
 * (see test/historicalFixtures.js). They prove request construction, loading / empty / error
 * states, pagination, filters, historical labelling, geographic uncertainty and unit display.
 */

/** @param {ReturnType<typeof mockFetch>} fetchImpl @param {string} pathname */
const callsTo = (fetchImpl, pathname) =>
  fetchImpl.mock.calls.map(([u]) => new URL(String(u))).filter((u) => u.pathname === pathname);

const MANDI_ALPHA = id(101);

/** The select whose label is `name`. */
function selectLabelled(name) {
  const label = [...document.querySelectorAll('label')].find((l) => l.textContent === name);
  return /** @type {HTMLSelectElement} */ (
    document.getElementById(must(must(label).getAttribute('for')))
  );
}
function choose(select, value) {
  fireEvent.change(select, { target: { value } });
}

describe('Dashboard (historical mandi prices)', () => {
  it('shows a loading state, loads markets from /markets, and requests summary + observations for the 90-day window', async () => {
    const fetchImpl = mockFetch(healthyHandlers());
    renderApp('/dashboard', { fetchImpl });
    expect(await screen.findAllByRole('status', { name: 'Loading' })).not.toHaveLength(0);
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });

    const summaryCall = callsTo(fetchImpl, '/api/v1/mandi-prices/summary')[0];
    expect(summaryCall.searchParams.get('commodity_id')).toBe(MANDI_ALPHA);
    expect(summaryCall.searchParams.get('from')).toBe('2023-12-30');
    expect(summaryCall.searchParams.get('to')).toBe('2024-03-28');

    const pricesCall = callsTo(fetchImpl, '/api/v1/mandi-prices')[0];
    expect(pricesCall.searchParams.get('commodity_id')).toBe(MANDI_ALPHA);
    expect(pricesCall.searchParams.get('limit')).toBe('25');

    const marketDirectoryCalls = callsTo(fetchImpl, '/api/v1/markets');
    expect(marketDirectoryCalls.length).toBeGreaterThanOrEqual(1);
    expect(marketDirectoryCalls[0].searchParams.get('limit')).toBe('50');
    expect(callsTo(fetchImpl, '/api/v1/mandi-prices/latest')).toHaveLength(0);
  });

  it('loads mandis beyond page 1 via cursor pagination, allows selecting page-2 mandis, and supports server search', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/markets': (url) => {
          if (url.searchParams.get('q') === 'rampur') {
            return { body: listBody([market(204, 'Rampur Mandi')], { limit: 50 }) };
          }
          if (url.searchParams.get('cursor') === 'page-2-cursor') {
            return { body: listBody([market(203, 'Synthetic Mandi C')], { limit: 50 }) };
          }
          return {
            body: listBody(MARKETS, { limit: 50, hasMore: true, next: 'page-2-cursor' }),
          };
        },
      }),
    );
    renderApp('/dashboard', { fetchImpl });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });

    const mandiSelect = selectLabelled('Mandi');
    expect([...mandiSelect.options].map((o) => o.value)).toEqual(['', id(201), id(202)]);
    expect(screen.getByText(/showing 2 mandis so far; more are available/i)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: /load more mandis/i }));
    await waitFor(() =>
      expect([...mandiSelect.options].map((o) => o.value)).toEqual(['', id(201), id(202), id(203)]),
    );
    expect(
      callsTo(fetchImpl, '/api/v1/markets').some(
        (u) => u.searchParams.get('cursor') === 'page-2-cursor',
      ),
    ).toBe(true);

    choose(mandiSelect, id(203));
    await waitFor(() =>
      expect(
        callsTo(fetchImpl, '/api/v1/mandi-prices/summary').some(
          (u) => u.searchParams.get('market_id') === id(203),
        ),
      ).toBe(true),
    );
    expect(
      callsTo(fetchImpl, '/api/v1/mandi-prices').some(
        (u) => u.searchParams.get('market_id') === id(203),
      ),
    ).toBe(true);
    expect(screen.getByText(/scope: .*synthetic mandi c/i)).toBeVisible();

    fireEvent.change(screen.getByRole('searchbox', { name: /search mandis/i }), {
      target: { value: ' rampur ' },
    });
    await waitFor(() =>
      expect(
        callsTo(fetchImpl, '/api/v1/markets').some((u) => u.searchParams.get('q') === 'rampur'),
      ).toBe(true),
    );
    await waitFor(() =>
      expect([...mandiSelect.options].map((o) => o.value)).toEqual(['', id(204)]),
    );
  });

  it('shows a retry control when the market directory fails without blocking commodity summary', async () => {
    let failMarkets = true;
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/markets': () =>
          failMarkets
            ? { status: 500, body: { error: { code: 'INTERNAL_ERROR' } } }
            : { body: listBody(MARKETS, { limit: 50 }) },
      }),
    );
    renderApp('/dashboard', { fetchImpl });
    expect(await screen.findByText(/could not load market directory/i)).toBeVisible();
    expect(selectLabelled('Mandi')).toBeDisabled();
    failMarkets = false;
    fireEvent.click(screen.getByRole('button', { name: /retry markets/i }));
    await waitFor(() => expect(selectLabelled('Mandi')).toBeEnabled());
    expect([...selectLabelled('Mandi').options].map((o) => o.value)).toEqual([
      '',
      id(201),
      id(202),
    ]);
  });

  it('offers only mandi commodities in Commodity selector, renders historical KPIs and daily chart without fabricating missing days', async () => {
    renderApp('/dashboard', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });

    const select = selectLabelled('Commodity');
    expect([...select.options].map((o) => o.textContent)).toEqual([
      'Select mandi commodity',
      'Testcrop Alpha (120 rows)',
    ]);

    const main = screen.getByRole('main');
    expect(main.textContent).toMatch(/Historical snapshot · is_live: false/);
    expect(main.textContent).toMatch(/₹2,225/);
    expect(main.textContent).toMatch(
      /INR\/quintal \(assumed from documentation, not independently confirmed\)/,
    );
    expect(main.textContent).toMatch(/₹1,950 – ₹2,500/);
    expect(main.textContent).toMatch(/Sources: synthetic_source/);
    expect(main.textContent).toMatch(/Missing days omitted · not interpolated/);
    expect(main.textContent).not.toMatch(/[+-]\s?\d+(\.\d+)?\s?%/);

    const chart = await screen.findByRole('img', {
      name: /historical modal prices, 2 observations/i,
    });
    expect(chart).toHaveAccessibleName(/between ₹2,100 and ₹2,350/);
  });

  it('filters by State, District status, and Mandi from /markets, and passes filters to summary and observations', async () => {
    const fetchImpl = mockFetch(healthyHandlers());
    renderApp('/dashboard', { fetchImpl });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });

    expect(selectLabelled('District')).toBeDisabled();
    expect(screen.getByText('Choose a state first.')).toBeVisible();
    expect(screen.queryByText(/Not available until the registry is loaded/i)).toBeNull();

    choose(selectLabelled('State'), id(11));
    await waitFor(() =>
      expect(
        callsTo(fetchImpl, '/api/v1/markets').some(
          (u) => u.searchParams.get('state_id') === id(11),
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(selectLabelled('District')).toBeEnabled());

    choose(selectLabelled('District'), id(31));
    await waitFor(() =>
      expect(
        callsTo(fetchImpl, '/api/v1/mandi-prices/summary').some(
          (u) =>
            u.searchParams.get('state_id') === id(11) &&
            u.searchParams.get('district_id') === id(31),
        ),
      ).toBe(true),
    );
    expect(
      callsTo(fetchImpl, '/api/v1/mandi-prices').some(
        (u) =>
          u.searchParams.get('state_id') === id(11) && u.searchParams.get('district_id') === id(31),
      ),
    ).toBe(true);

    choose(selectLabelled('District status'), 'unresolved');
    await waitFor(() =>
      expect(
        callsTo(fetchImpl, '/api/v1/mandi-prices/summary').some(
          (u) =>
            u.searchParams.get('state_id') === id(11) &&
            u.searchParams.get('district_status') === 'unresolved',
        ),
      ).toBe(true),
    );
    expect(
      callsTo(fetchImpl, '/api/v1/mandi-prices').some(
        (u) =>
          u.searchParams.get('state_id') === id(11) &&
          u.searchParams.get('district_status') === 'unresolved',
      ),
    ).toBe(true);

    choose(selectLabelled('Mandi'), id(202));
    await waitFor(() =>
      expect(
        callsTo(fetchImpl, '/api/v1/mandi-prices/summary').some(
          (u) => u.searchParams.get('market_id') === id(202),
        ),
      ).toBe(true),
    );
    expect(screen.getAllByText(/district unresolved/i).length).toBeGreaterThanOrEqual(2);
  });

  it('updates summary and observations on valid date-window edits and blocks invalid >366-day windows locally', async () => {
    const fetchImpl = mockFetch(healthyHandlers());
    renderApp('/dashboard', { fetchImpl });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });

    const fromInput = screen.getByLabelText(/^From$/i);
    const toInput = screen.getByLabelText(/^To$/i);
    fireEvent.change(fromInput, { target: { value: '2024-03-01' } });
    fireEvent.change(toInput, { target: { value: '2024-03-28' } });

    await waitFor(() =>
      expect(
        callsTo(fetchImpl, '/api/v1/mandi-prices/summary').some(
          (u) =>
            u.searchParams.get('from') === '2024-03-01' &&
            u.searchParams.get('to') === '2024-03-28',
        ),
      ).toBe(true),
    );

    const beforeCount = callsTo(fetchImpl, '/api/v1/mandi-prices/summary').length;
    fireEvent.change(fromInput, { target: { value: '2022-01-01' } });
    expect((await screen.findAllByText(/select a valid date window/i))[0]).toBeVisible();
    expect(callsTo(fetchImpl, '/api/v1/mandi-prices/summary')).toHaveLength(beforeCount);
  });

  it('shows actual names, modal price with its original unit, date, source and historical labels', async () => {
    renderApp('/dashboard', { fetchImpl: mockFetch(healthyHandlers()) });
    const card = up(await screen.findByText('Synthetic Mandi A', { selector: 'h3' }), 'article');
    expect(within(card).getByText('₹2,000')).toBeVisible();
    expect(card.textContent).toMatch(/modal price per quintal \(unit assumed\)/);
    expect(card.textContent).toMatch(/Observed 28 Mar 2024/);
    expect(card.textContent).toMatch(/Min ₹1,900 · Max ₹2,100/);
    expect(card.textContent).toMatch(/Source: synthetic_source/);
    expect(card.textContent).toMatch(/historical record, not a live price/);
  });

  it('shows an error state with a working retry when the summary or prices cannot be loaded', async () => {
    let fail = true;
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/mandi-prices/summary': () =>
          fail
            ? { status: 500, body: { error: { code: 'INTERNAL_ERROR' } } }
            : { body: summaryBody() },
        '/api/v1/mandi-prices': () =>
          fail
            ? { status: 500, body: { error: { code: 'INTERNAL_ERROR' } } }
            : { body: listBody([observation(301, MARKETS[0])]) },
      }),
    );
    renderApp('/dashboard', { fetchImpl });
    const alerts = await screen.findAllByRole('alert');
    expect(alerts[0]).toHaveTextContent(/could not load this data/i);
    expect(alerts[0]).toHaveTextContent(/problem while reading the historical data/i);
    expect(screen.queryByText('Synthetic Mandi A', { selector: 'h3' })).not.toBeInTheDocument();
    fail = false;
    for (const alert of alerts) {
      const btn = within(alert).queryByRole('button', { name: /try again/i });
      if (btn) fireEvent.click(btn);
    }
    expect(await screen.findByText('Synthetic Mandi A', { selector: 'h3' })).toBeVisible();
  });

  it('shows explicit empty states when the window has no summary or observation rows', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/mandi-prices/summary': () => ({
          body: summaryBody({
            summary: {
              observation_count: 0,
              market_count: 0,
              avg_modal_price: null,
              min_price: null,
              max_price: null,
              first_observed_date: null,
              last_observed_date: null,
              price_currency: null,
              price_unit: null,
              unit_basis: null,
              mixed_units: false,
              sources: [],
            },
            series: [],
          }),
        }),
        '/api/v1/mandi-prices': () => ({ body: listBody([]) }),
      }),
    );
    renderApp('/dashboard', { fetchImpl });
    expect(
      await screen.findByText(/no mandi observations exist for these filters between/i),
    ).toBeVisible();
    expect(
      await screen.findByText(/no mandi observations match these filters between/i),
    ).toBeVisible();
  });

  it('refuses numeric KPI aggregation and trend chart when summary reports mixed_units', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/mandi-prices/summary': () => ({
          body: summaryBody({
            summary: {
              avg_modal_price: null,
              min_price: null,
              max_price: null,
              price_currency: null,
              price_unit: null,
              unit_basis: 'mixed',
              mixed_units: true,
            },
            series: [
              {
                observed_date: '2024-03-18',
                avg_modal_price: null,
                min_price: null,
                max_price: null,
                observation_count: 1,
                market_count: 1,
              },
            ],
          }),
        }),
      }),
    );
    renderApp('/dashboard', { fetchImpl });
    expect((await screen.findAllByText(/multiple units or unit bases/i))[0]).toBeVisible();
    expect(
      await screen.findByText(/trend chart hidden because matching records span multiple units/i),
    ).toBeVisible();
  });

  it('keeps the widgets and says so when no commodity has mandi-level data (no placeholders invented)', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/commodities': () => ({
          body: listBody([COMMODITIES[1], COMMODITIES[2]], { limit: 500 }),
        }),
      }),
    );
    renderApp('/dashboard', { fetchImpl });
    expect(
      await screen.findByText(
        /no commodity with mandi-level observations is available in the historical archive/i,
      ),
    ).toBeVisible();
    expect(callsTo(fetchImpl, '/api/v1/mandi-prices')).toHaveLength(0);
    expect(callsTo(fetchImpl, '/api/v1/mandi-prices/summary')).toHaveLength(0);
    expect(screen.getByRole('heading', { name: 'Daily modal price trend' })).toBeVisible();
  });

  it('flags a provisional state mapping and shows differing source labels', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/mandi-prices': () => ({
          body: listBody([
            observation(301, MARKETS[0], {
              state: {
                id: id(11),
                name: 'SYNTHETIC KERALA',
                mapping_status: 'provisional',
                mapping_note: 'x',
              },
              source_labels: { state: 'Keralam', district: 'd', market: 'm', commodity: 'c' },
            }),
            observation(302, MARKETS[1], {
              source_labels: {
                state: 'Old Name',
                district: 'oddly spelled district',
                market: 'm',
                commodity: 'c',
              },
            }),
          ]),
        }),
      }),
    );
    renderApp('/dashboard', { fetchImpl });
    await screen.findByText(/provisional state mapping/i);
    expect(screen.getByText(/provisional state mapping: “Keralam”/i)).toBeVisible();
    expect(screen.getByText(/source label: “Old Name”/i)).toBeVisible();
  });

  it('shows the original unit and omits the "assumed" note when the source states the unit', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/mandi-prices': () => ({
          body: listBody([
            observation(301, MARKETS[0], {
              price_unit: 'bundle',
              unit_basis: 'source_stated',
              source_price_unit_label: 'Rs./Bundle',
            }),
          ]),
        }),
      }),
    );
    renderApp('/dashboard', { fetchImpl });
    const card = up(await screen.findByText('Synthetic Mandi A', { selector: 'h3' }), 'article');
    expect(card.textContent).toMatch(/modal price per bundle/);
    expect(card.textContent).not.toMatch(/unit assumed/);
  });

  it('explains KPI metrics, prominent latest date, selected range, and non-zero missing-day semantics', async () => {
    renderApp('/dashboard', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });
    const main = screen.getByRole('main');
    expect(main.textContent).toMatch(/Date range: 30 Dec 2023 – 28 Mar 2024 \(90 days\)/);
    expect(main.textContent).toMatch(/most commonly traded \(modal\) price/i);
    expect(main.textContent).toMatch(/Lowest minimum and highest maximum price reported/i);
    expect(main.textContent).toMatch(/Latest observed date/);
    expect(main.textContent).toMatch(/Historical archive date \(not live\)/);
    expect(main.textContent).toMatch(/never that the price was ₹0/);
  });

  it('compares two mandis read-only over the same commodity and date window, and refuses incompatible units', async () => {
    let mismatchCompare = false;
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/mandi-prices/summary': (url) => {
          if (url.searchParams.get('market_id') === id(202)) {
            return {
              body: summaryBody({
                summary: mismatchCompare
                  ? { avg_modal_price: 45, price_unit: 'bundle', unit_basis: 'source_stated' }
                  : {
                      observation_count: 4,
                      market_count: 1,
                      avg_modal_price: 2650,
                      min_price: 2400,
                      max_price: 2900,
                    },
              }),
            };
          }
          return { body: summaryBody() };
        },
      }),
    );
    renderApp('/dashboard', { fetchImpl });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });

    choose(selectLabelled('Compare with mandi'), id(202));
    expect(await screen.findByText(/Compared mandi: Synthetic Mandi B/i)).toBeVisible();
    expect(screen.getByText('₹2,650')).toBeVisible();
    expect(
      callsTo(fetchImpl, '/api/v1/mandi-prices/summary').some(
        (u) =>
          u.searchParams.get('market_id') === id(202) &&
          u.searchParams.get('commodity_id') === MANDI_ALPHA &&
          u.searchParams.get('from') === '2023-12-30' &&
          u.searchParams.get('to') === '2024-03-28',
      ),
    ).toBe(true);

    mismatchCompare = true;
    choose(selectLabelled('Compare with mandi'), '');
    choose(selectLabelled('Compare with mandi'), id(202));
    // Re-selecting triggers fresh summary check only on parameter change; switch State then pick mismatching unit
    choose(selectLabelled('State'), id(11));
    await waitFor(() =>
      expect(
        callsTo(fetchImpl, '/api/v1/markets').some(
          (u) => u.searchParams.get('state_id') === id(11),
        ),
      ).toBe(true),
    );
    choose(selectLabelled('Compare with mandi'), id(202));
    expect(await screen.findByText(/cannot compare numeric prices/i)).toBeVisible();
    expect(screen.getAllByText('Not comparable')).toHaveLength(2);
  });

  it('displays available historical dataset coverage, state/mandi counts, limitations, and keeps /sources lazy', async () => {
    const fetchImpl = mockFetch(healthyHandlers());
    renderApp('/dashboard', { fetchImpl });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });

    const coverageCard = up(
      screen.getByRole('heading', { name: /available agricultural market data & coverage/i }),
      'section',
    );
    expect(coverageCard.textContent).toMatch(/120 rows/);
    expect(coverageCard.textContent).toMatch(/2 Jan 2024 to 28 Mar 2024/);
    expect(coverageCard.textContent).toMatch(/900 rows/);
    expect(coverageCard.textContent).toMatch(/1 Jan 2022 to 2 Jul 2026/);
    expect(coverageCard.textContent).toMatch(/National & WPI series/i);
    expect(coverageCard.textContent).toMatch(/2 states & UTs/);
    expect(coverageCard.textContent).toMatch(/All 2 mandis are unverified/);
    expect(coverageCard.textContent).toMatch(
      /1 mandis \(5 observations\) have unresolved districts/,
    );
    expect(coverageCard.textContent).toMatch(/What you can explore now:/);
    expect(coverageCard.textContent).toMatch(/Not yet available:/);

    expect(callsTo(fetchImpl, '/api/v1/sources')).toHaveLength(0);
    expect(callsTo(fetchImpl, '/api/v1/geography/unresolved')).toHaveLength(0);
    expect(screen.getByText('Data quality and coverage')).toBeInTheDocument();
  });

  it('presents OGD daily-batch freshness clearly alongside historical records without claiming live rates', async () => {
    const freshness = {
      tier: 'fresh_api_updates',
      is_live: false,
      has_verified_api_updates: true,
      has_fresh_updates: true,
      stale_after_days: 7,
      historical_last_date: '2025-06-11',
      api_last_date: '2026-12-22',
      api_age_days: 0,
      last_api_import_at: '2026-12-22T11:40:52.230Z',
    };
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/coverage': () => ({
          body: {
            data: {
              ...COVERAGE,
              freshness,
              granularities: {
                ...COVERAGE.granularities,
                mandi_daily: {
                  ...COVERAGE.granularities.mandi_daily,
                  observations: 214,
                  last_date: '2026-12-22',
                },
              },
            },
            meta: { ...META, granularity: 'coverage', freshness },
          },
        }),
        '/api/v1/mandi-prices/summary': () => ({
          body: summaryBody({
            summary: {
              observation_count: 94,
              market_count: 93,
              avg_modal_price: 3848.3,
              min_price: 700,
              max_price: 6500,
              first_observed_date: '2026-12-22',
              last_observed_date: '2026-12-22',
              sources: [
                {
                  code: 'ogd_mandi_daily_prices_api',
                  name: 'data.gov.in Current Daily Price',
                },
              ],
            },
            meta: { ...META, granularity: 'mandi_daily', freshness },
          }),
        }),
        '/api/v1/mandi-prices': () => ({
          body: listBody(
            [
              observation(301, MARKETS[0], {
                observed_date: '2026-12-22',
                provenance: {
                  source_code: 'ogd_mandi_daily_prices_api',
                  source_file_id: id(901),
                  ingestion_run_id: id(902),
                  source_row_number: 4,
                  is_historical_snapshot: false,
                  is_synthetic: false,
                  quality_status: 'accepted',
                  quality_flags: [],
                },
              }),
              observation(302, MARKETS[1], { observed_date: '2025-06-11' }),
            ],
            { limit: 100, meta: { ...META, granularity: 'mandi_daily' } },
          ),
        }),
      }),
    );

    renderApp('/dashboard', { fetchImpl });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });

    const main = screen.getByRole('main');
    expect(main.textContent).toMatch(/Historical snapshot · is_live: false/);
    expect(
      screen.getAllByText(/OGD daily updates · latest 22 Dec 2026 · not live/i).length,
    ).toBeGreaterThanOrEqual(2);
    expect(main.textContent).toMatch(/Historical \+ OGD daily batch date \(not live\)/);
    expect(main.textContent).not.toMatch(/Historical archive data only/);
    expect(main.textContent).toMatch(
      /Archive ends 11 Jun 2025; OGD API updates reach 22 Dec 2026\./,
    );

    const apiCard = up(screen.getByText('Synthetic Mandi A', { selector: 'h3' }), 'article');
    expect(apiCard.textContent).toMatch(
      /Source: ogd_mandi_daily_prices_api · batch row 4 · official government API daily batch, not a live price/,
    );
    const histCard = up(screen.getByText('Synthetic Mandi B', { selector: 'h3' }), 'article');
    expect(histCard.textContent).toMatch(/historical record, not a live price/);
  });
});

describe('Market Explorer (historical mandi prices)', () => {
  it('lists the real directory with unverified status and unresolved districts exactly as labelled', async () => {
    const fetchImpl = mockFetch(healthyHandlers());
    renderApp('/markets', { fetchImpl });
    expect(await screen.findAllByRole('status', { name: 'Loading' })).not.toHaveLength(0);
    const a = up(await screen.findByText('Synthetic Mandi A', { selector: 'h3' }), 'article');
    const b = up(screen.getByText('Synthetic Mandi B', { selector: 'h3' }), 'article');
    expect(within(a).getByText('Unverified market')).toBeVisible();
    expect(a.textContent).toMatch(/District: SYNTHETIC DISTRICT/);
    expect(within(b).getByText('Unverified market')).toBeVisible();
    expect(within(b).getByText('District unresolved')).toBeVisible();
    expect(b.textContent).toMatch(/District not resolved · source label “oddly spelled district”/);
    expect(screen.getByRole('main').textContent).toMatch(/Mandis \(all unverified\)/);
    const first = callsTo(fetchImpl, '/api/v1/markets')[0];
    expect(first.searchParams.get('limit')).toBe('50');
  });

  it('uses server-side pagination: Load more sends the cursor and appends the next page', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/markets': (url) =>
          url.searchParams.get('cursor') === 'cursor-2'
            ? { body: listBody([market(203, 'Synthetic Mandi C')], { limit: 50 }) }
            : { body: listBody(MARKETS, { limit: 50, hasMore: true, next: 'cursor-2' }) },
      }),
    );
    renderApp('/markets', { fetchImpl });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });
    expect(screen.getByText(/showing 2 mandis so far; more are available/i)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /load more mandis/i }));
    expect(await screen.findByText('Synthetic Mandi C', { selector: 'h3' })).toBeVisible();
    expect(screen.getByText('Synthetic Mandi A', { selector: 'h3' })).toBeVisible();
    expect(screen.getByText(/showing 3 mandis: all that match/i)).toBeVisible();
    expect(screen.queryByRole('button', { name: /load more mandis/i })).not.toBeInTheDocument();
    const calls = callsTo(fetchImpl, '/api/v1/markets');
    expect(calls.map((u) => u.searchParams.get('cursor'))).toEqual([null, 'cursor-2']);
  });

  it('filters by state, then district (which depends on the state), district status and search text', async () => {
    const fetchImpl = mockFetch(healthyHandlers());
    renderApp('/markets', { fetchImpl });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });
    fireEvent.click(screen.getByRole('button', { name: /open filters/i }));
    const dialog = screen.getByRole('dialog', { name: 'Filters' });
    const inDialog = (name) => {
      const label = [...dialog.querySelectorAll('label')].find((l) => l.textContent === name);
      return /** @type {HTMLSelectElement} */ (
        dialog.querySelector(`#${CSS.escape(must(must(label).getAttribute('for')))}`)
      );
    };

    // The district filter is unavailable until a state is chosen.
    expect(inDialog('District')).toBeDisabled();
    expect(callsTo(fetchImpl, '/api/v1/districts')).toHaveLength(0);
    choose(inDialog('State'), id(11));
    await waitFor(() => expect(inDialog('District')).toBeEnabled());
    expect(callsTo(fetchImpl, '/api/v1/districts')[0].searchParams.get('state_id')).toBe(id(11));
    await waitFor(() =>
      expect(must(callsTo(fetchImpl, '/api/v1/markets').at(-1)).searchParams.get('state_id')).toBe(
        id(11),
      ),
    );

    choose(inDialog('District'), id(31));
    await waitFor(() =>
      expect(
        must(callsTo(fetchImpl, '/api/v1/markets').at(-1)).searchParams.get('district_id'),
      ).toBe(id(31)),
    );
    choose(inDialog('District status'), 'unresolved');
    await waitFor(() =>
      expect(
        must(callsTo(fetchImpl, '/api/v1/markets').at(-1)).searchParams.get('district_status'),
      ).toBe('unresolved'),
    );

    // Changing the state clears the district.
    choose(inDialog('State'), id(12));
    expect(inDialog('District').value).toBe('');
    await waitFor(() => {
      const last = must(callsTo(fetchImpl, '/api/v1/markets').at(-1)).searchParams;
      expect(last.get('state_id')).toBe(id(12));
      expect(last.has('district_id')).toBe(false);
    });
    fireEvent.click(within(dialog).getAllByRole('button', { name: /close/i })[0]);

    fireEvent.change(screen.getByRole('searchbox', { name: /search mandis by name/i }), {
      target: { value: ' rampur ' },
    });
    await waitFor(() =>
      expect(must(callsTo(fetchImpl, '/api/v1/markets').at(-1)).searchParams.get('q')).toBe(
        'rampur',
      ),
    );
  });

  it("shows the mandi prices of a chosen market, within the market's own latest 90 days", async () => {
    const fetchImpl = mockFetch(healthyHandlers());
    renderApp('/markets', { fetchImpl });
    fireEvent.click(
      await screen.findByRole('button', { name: /view prices for synthetic mandi a/i }),
    );
    // Wait for the observation CARDS, not for a date that also appears in notes rendered earlier.
    expect(await screen.findAllByText(/Source: synthetic_source/)).not.toHaveLength(0);
    expect(callsTo(fetchImpl, `/api/v1/markets/${id(201)}`)).toHaveLength(1);
    const prices = must(callsTo(fetchImpl, '/api/v1/mandi-prices').at(-1));
    expect(prices.searchParams.get('market_id')).toBe(id(201));
    expect(prices.searchParams.get('to')).toBe('2024-03-28');
    expect(prices.searchParams.get('from')).toBe('2023-12-30');
    expect(screen.getByRole('button', { name: /selected for synthetic mandi a/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('says clearly when no mandi observations exist for the filters, and never substitutes state prices', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({ '/api/v1/mandi-prices': () => ({ body: listBody([]) }) }),
    );
    renderApp('/markets', { fetchImpl });
    fireEvent.click(
      await screen.findByRole('button', { name: /view prices for synthetic mandi a/i }),
    );
    const empty = await screen.findByText(/no mandi observations exist for these filters between/i);
    expect(empty).toHaveTextContent(/state-level prices are not shown in their place/i);
    expect(callsTo(fetchImpl, '/api/v1/state-prices')).toHaveLength(0);
  });

  it('says so, and requests no prices, for a market that has no mandi observations at all', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({
        [`/api/v1/markets/${id(201)}`]: () => ({
          body: {
            data: {
              ...MARKETS[0],
              coverage: {
                mandi_daily: { observations: 0, first_date: null, last_date: null, commodities: 0 },
              },
            },
            meta: META,
          },
        }),
      }),
    );
    renderApp('/markets', { fetchImpl });
    fireEvent.click(
      await screen.findByRole('button', { name: /view prices for synthetic mandi a/i }),
    );
    expect(
      await screen.findByText(/has no mandi-level observations in the historical files/i),
    ).toBeVisible();
    expect(callsTo(fetchImpl, '/api/v1/mandi-prices')).toHaveLength(0);
  });

  it('shows an error state when the directory cannot be loaded, and recovers on retry', async () => {
    let fail = true;
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/markets': () =>
          fail
            ? { status: 503, body: { error: { code: 'DEPENDENCY_UNREACHABLE' } } }
            : { body: listBody(MARKETS) },
      }),
    );
    renderApp('/markets', { fetchImpl });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/could not load this data/i);
    fail = false;
    fireEvent.click(within(alert).getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Synthetic Mandi A', { selector: 'h3' })).toBeVisible();
  });

  it('shows an explicit empty directory state for filters that match nothing', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({ '/api/v1/markets': () => ({ body: listBody([]) }) }),
    );
    renderApp('/markets', { fetchImpl });
    expect(await screen.findByText(/no mandi matches these filters/i)).toBeVisible();
  });

  it('offers only the commodities with mandi data and says the rest are state-level only', async () => {
    renderApp('/markets', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });
    const select = selectLabelled('Commodity');
    expect([...select.options].map((o) => o.textContent)).toEqual([
      'All commodities',
      'Testcrop Alpha',
    ]);
    expect(
      screen.getByText(/only 1 of 3 commodities have mandi-level observations; the others/i),
    ).toBeVisible();
  });

  it('preselects the commodity from the Commodities page link and requests its prices', async () => {
    const fetchImpl = mockFetch(healthyHandlers());
    renderApp(`/markets?commodity=${MANDI_ALPHA}`, { fetchImpl });
    // Wait for the observation CARDS (they alone carry the source line); a date such as 28 Mar 2024
    // also appears in notes that render before the prices request has even been sent.
    await screen.findAllByText(/Source: synthetic_source/);
    expect(selectLabelled('Commodity').value).toBe(MANDI_ALPHA);
    const prices = must(callsTo(fetchImpl, '/api/v1/mandi-prices').at(-1));
    expect(prices.searchParams.get('commodity_id')).toBe(MANDI_ALPHA);
  });

  it('rejects an over-long date window locally and sends no request for it', async () => {
    const fetchImpl = mockFetch(healthyHandlers());
    renderApp(`/markets?commodity=${MANDI_ALPHA}`, { fetchImpl });
    // Wait for the observation CARDS (they alone carry the source line); a date such as 28 Mar 2024
    // also appears in notes that render before the prices request has even been sent.
    await screen.findAllByText(/Source: synthetic_source/);
    const before = callsTo(fetchImpl, '/api/v1/mandi-prices').length;
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2022-01-01' } });
    expect(await screen.findByText(/choose a window of at most 366 days/i)).toBeVisible();
    expect(callsTo(fetchImpl, '/api/v1/mandi-prices')).toHaveLength(before);
  });

  it('labels the mandi price list as historical, mandi-level and unit-assumed', async () => {
    renderApp('/markets', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });
    const text = screen.getByRole('main').textContent;
    expect(text).toMatch(/Historical data · not live/i);
    expect(text).toMatch(/Mandi-level · not live/i);
    expect(text).toMatch(/INR per quintal; the file states no unit, so the unit is an assumption/);
    expect(text).toMatch(/State-level prices are never used to fill missing mandi prices/);
  });
});

describe('Commodities (real catalogue, coverage tiers)', () => {
  it('distinguishes mandi-level, state-level-only and no-observation commodities and never implies all have mandi data', async () => {
    renderApp('/commodities', { fetchImpl: mockFetch(healthyHandlers()) });
    expect(await screen.findAllByRole('status', { name: 'Loading' })).not.toHaveLength(0);
    const alpha = up(await screen.findByText('Testcrop Alpha', { selector: 'h3' }), 'article');
    const beta = up(screen.getByText('Testcrop Beta', { selector: 'h3' }), 'article');
    const gamma = up(screen.getByText('Testcrop Gamma', { selector: 'h3' }), 'article');
    expect(within(alpha).getByText('Mandi-level observations')).toBeVisible();
    expect(within(beta).getByText('State-level observations only')).toBeVisible();
    expect(within(gamma).getByText('No price observations')).toBeVisible();
    const summary = screen.getByText(/commodities have mandi-level observations/i);
    expect(summary).toHaveTextContent(
      /1 of 3 commodities have mandi-level observations; 1 have state-level observations only; 1 have no price observations/,
    );
    expect(summary).toHaveTextContent(/state-level data is never shown as mandi-level/i);
  });

  it('shows observation counts and date ranges per granularity, separately', async () => {
    renderApp('/commodities', { fetchImpl: mockFetch(healthyHandlers()) });
    const alpha = up(await screen.findByText('Testcrop Alpha', { selector: 'h3' }), 'article');
    expect(alpha.textContent).toMatch(
      /Mandi-level daily: 120 observations, 2 Jan 2024 to 28 Mar 2024/,
    );
    expect(alpha.textContent).toMatch(
      /State-level daily: 900 observations, 1 Jan 2022 to 2 Jul 2026/,
    );
    expect(alpha.textContent).toMatch(/National monthly: none/);
    const gamma = up(screen.getByText('Testcrop Gamma', { selector: 'h3' }), 'article');
    expect(gamma.textContent).toMatch(/Mandi-level daily: none/);
  });

  it('filters by category, by coverage tier and by search text, all from the loaded catalogue', async () => {
    renderApp('/commodities', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByText('Testcrop Alpha', { selector: 'h3' });
    const names = () => screen.queryAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(names()).toEqual(['Testcrop Alpha', 'Testcrop Beta', 'Testcrop Gamma']);

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Category' })).getByRole('button', {
        name: 'Pulses',
      }),
    );
    expect(names()).toEqual(['Testcrop Beta', 'Testcrop Gamma']);
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Observed coverage' })).getByRole('button', {
        name: 'State-level only',
      }),
    );
    expect(names()).toEqual(['Testcrop Beta']);
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Category' })).getByRole('button', {
        name: 'All crops',
      }),
    );
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Observed coverage' })).getByRole('button', {
        name: 'Any coverage',
      }),
    );
    fireEvent.change(screen.getByRole('searchbox', { name: /search commodities/i }), {
      target: { value: 'gamma' },
    });
    expect(names()).toEqual(['Testcrop Gamma']);
    expect(screen.getByText(/1 of 3 commodities match/i)).toBeVisible();
    fireEvent.change(screen.getByRole('searchbox', { name: /search commodities/i }), {
      target: { value: 'zzz' },
    });
    expect(screen.getByText(/no commodity matches these filters/i)).toBeVisible();
  });

  it('keeps similar commodity names separate (nothing is merged silently)', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/commodities': () => ({
          body: listBody(
            [
              commodity(111, 'Barley (Jau)', 'Cereals', {
                national: { observations: 3, first_date: '2020-01-01', last_date: '2020-03-01' },
              }),
              commodity(112, 'Barley(Jau)', 'Cereals', {
                state: { observations: 5, first_date: '2024-01-01', last_date: '2024-01-05' },
              }),
            ],
            { limit: 500 },
          ),
        }),
      }),
    );
    renderApp('/commodities', { fetchImpl });
    expect(await screen.findByText('Barley (Jau)', { selector: 'h3' })).toBeVisible();
    expect(screen.getByText('Barley(Jau)', { selector: 'h3' })).toBeVisible();
  });

  it('spotlights a commodity through the searchable selector, and links to its mandis only when it has mandi-level data', async () => {
    renderApp('/commodities', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByText('Testcrop Alpha', { selector: 'h3' });
    const spotlight = up(screen.getByRole('heading', { name: 'Spotlight' }), 'section');
    const box = within(spotlight).getByRole('combobox', { name: 'Commodity' });

    // Nothing selected: disabled, with a reason.
    expect(
      screen.getByRole('button', { name: /explore mandis for selected commodity/i }),
    ).toBeDisabled();

    // Search by name; the option carries its coverage information.
    fireEvent.change(box, { target: { value: 'beta' } });
    const beta = within(spotlight).getByRole('option', { name: /Testcrop Beta/ });
    expect(beta).toHaveTextContent(/State-level observations only: 900 state-level observations/);
    fireEvent.click(beta);
    expect(box).toHaveValue('Testcrop Beta');
    expect(
      screen.getByText(/has no mandi-level observations, so there are no mandis to explore/i),
    ).toBeVisible();
    expect(
      screen.queryByRole('link', { name: /explore mandis for selected commodity/i }),
    ).not.toBeInTheDocument();

    fireEvent.change(box, { target: { value: 'alpha' } });
    const alpha = within(spotlight).getByRole('option', { name: /Testcrop Alpha/ });
    expect(alpha).toHaveTextContent(/Mandi-level observations: 120 mandi observations/);
    fireEvent.click(alpha);
    expect(
      screen.getByRole('link', { name: /explore mandis for selected commodity/i }),
    ).toHaveAttribute('href', `/markets?commodity=${MANDI_ALPHA}`);
    expect(spotlight.textContent).toMatch(/not a statement about forecasting eligibility/i);

    // Clearing the selection returns to the empty spotlight.
    fireEvent.click(within(spotlight).getByRole('button', { name: /clear commodity/i }));
    expect(box).toHaveValue('');
    expect(
      screen.getByRole('button', { name: /explore mandis for selected commodity/i }),
    ).toBeDisabled();
  });

  it('shows more of a long catalogue in steps', async () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      commodity(500 + i, `Testcrop ${String(i).padStart(2, '0')}`, 'Others', {}),
    );
    const fetchImpl = mockFetch(
      healthyHandlers({ '/api/v1/commodities': () => ({ body: listBody(many, { limit: 500 }) }) }),
    );
    renderApp('/commodities', { fetchImpl });
    await screen.findByText('Testcrop 00', { selector: 'h3' });
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(25);
    expect(screen.getByText('Showing 25 of 30')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /show more commodities/i }));
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(30);
  });

  it('shows an error state when the catalogue cannot be loaded, and requests it once with limit 500', async () => {
    let fail = true;
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/commodities': () =>
          fail ? { status: 500, body: {} } : { body: listBody(COMMODITIES, { limit: 500 }) },
      }),
    );
    renderApp('/commodities', { fetchImpl });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/could not load this data/i);
    fail = false;
    fireEvent.click(within(alert).getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Testcrop Alpha', { selector: 'h3' })).toBeVisible();
    expect(callsTo(fetchImpl, '/api/v1/commodities')[0].searchParams.get('limit')).toBe('500');
  });

  it('labels the page as historical data and does not claim forecasting eligibility', async () => {
    renderApp('/commodities', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByText('Testcrop Alpha', { selector: 'h3' });
    const text = screen.getByRole('main').textContent;
    expect(text).toMatch(/Historical data · not live/i);
    expect(text).toMatch(/No tier has been assigned yet/);
    expect(text).toMatch(/nothing about forecasting eligibility/);
  });

  it('shows dataset coverage summary and mandi vs state separation on the Commodities page', async () => {
    renderApp('/commodities', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByText('Testcrop Alpha', { selector: 'h3' });
    const overview = up(
      await screen.findByRole('heading', {
        name: /available agricultural market data & coverage/i,
      }),
      'section',
    );
    expect(overview.textContent).toMatch(/1 commodities \(Testcrop Alpha\)/);
    expect(overview.textContent).toMatch(/2 of 3 commodities across 2 states\/UTs/);
    expect(overview.textContent).toMatch(/All 2 mandis are unverified/);
    expect(overview.textContent).toMatch(/Not yet available:/);
  });
});

describe('historical data integrity across the integrated pages', () => {
  it('only ever sends GET requests to /api/v1 historical endpoints and never to state-level prices', async () => {
    for (const path of ['/dashboard', '/markets', '/commodities']) {
      const fetchImpl = mockFetch(healthyHandlers());
      const { unmount } = renderApp(path, { fetchImpl });
      await screen.findByRole('main');
      await waitFor(() => expect(fetchImpl).toHaveBeenCalled());
      for (const [url, init] of fetchImpl.mock.calls) {
        const u = new URL(String(url));
        expect(init.method).toBe('GET');
        expect(u.origin).toBe('http://api.test');
        expect(u.pathname).toMatch(
          /^\/api\/v1\/(coverage|commodities|states|districts|markets|mandi-prices)(\/|$)/,
        );
        expect(u.pathname).not.toMatch(/state-prices|forecast|prices\/live/);
      }
      unmount();
    }
  });

  it('refuses to display a response that claims to be live', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/commodities': () => ({
          body: { ...listBody(COMMODITIES, { limit: 500 }), meta: { ...META, is_live: true } },
        }),
      }),
    );
    renderApp('/commodities', { fetchImpl });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/unexpected format, so it was not displayed/i);
    expect(screen.queryByText('Testcrop Alpha')).not.toBeInTheDocument();
  });

  it('invents no values when the API is unreachable: every integrated page shows an error, not data', async () => {
    for (const path of ['/dashboard', '/markets', '/commodities', '/forecast']) {
      const { unmount } = renderApp(path); // default fetch rejects (network failure)
      const alerts = await screen.findAllByRole('alert');
      expect(alerts.length).toBeGreaterThan(0);
      const text = screen.getByRole('main').textContent;
      expect(text).not.toMatch(/₹\s?\d/);
      unmount();
    }
  });

  it('keeps the AI Copilot preview free of personal API calls and fabricated figures on load', async () => {
    const fetchImpl = mockFetch(healthyHandlers());
    renderApp('/assistant', { fetchImpl });
    await screen.findByRole('main');
    expect(fetchImpl.mock.calls.filter(([u]) => String(u).includes('/api/v1/me'))).toHaveLength(0);
    expect(screen.getByRole('main').textContent).not.toMatch(/₹\s?\d/);
  });
});

describe('responsive navigation regression on the integrated pages', () => {
  it.each(['/dashboard', '/markets', '/commodities', '/forecast'])(
    '%s keeps the sidebar, the five-tab mobile bar and the menu button',
    async (path) => {
      renderApp(path, { fetchImpl: mockFetch(healthyHandlers()) });
      await screen.findByRole('main');
      const rail = screen.getByRole('navigation', { name: 'Main' });
      expect(within(rail).getAllByRole('link')).toHaveLength(NAV_ITEMS.length);
      const mobile = screen.getByRole('navigation', { name: 'Main (mobile)' });
      expect(
        within(mobile)
          .getAllByRole('link')
          .map((l) => l.getAttribute('href')),
      ).toEqual(['/dashboard', '/markets', '/forecast', '/commodities', '/profile']);
      expect(screen.getByRole('button', { name: 'Open menu' })).toBeInTheDocument();
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    },
  );

  it('keeps the page content in the same responsive grid classes as the Stitch layout', async () => {
    renderApp('/markets', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByRole('main');
    const grid = must(document.querySelector('.lg\\:grid-cols-12'));
    expect(grid.querySelector('.lg\\:col-span-5')).not.toBeNull();
    expect(grid.querySelector('.lg\\:col-span-7')).not.toBeNull();
  });
});

describe('first-time user experience clarity (Milestone 10.5)', () => {
  it('removes Preview pills from live historical pages while keeping Preview on unimplemented screens', async () => {
    renderApp('/dashboard', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });
    const rail = screen.getByRole('navigation', { name: 'Main' });
    expect(within(rail).getByRole('link', { name: 'Dashboard' }).textContent).not.toMatch(
      /Preview/,
    );
    expect(within(rail).getByRole('link', { name: 'Explore Markets' }).textContent).not.toMatch(
      /Preview/,
    );
    expect(within(rail).getByRole('link', { name: 'Commodities' }).textContent).not.toMatch(
      /Preview/,
    );
    expect(within(rail).getByRole('link', { name: /Price Forecasting/i }).textContent).not.toMatch(
      /Preview/,
    );
    expect(within(rail).getByRole('link', { name: /Compare Mandis/i }).textContent).not.toMatch(
      /Preview/,
    );
    expect(within(rail).getByRole('link', { name: /What-If Simulator/i }).textContent).toMatch(
      /Preview/,
    );
  });

  it('offers Reset filters and a direct jump link to side-by-side comparison on Dashboard', async () => {
    renderApp('/dashboard', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });
    expect(screen.getByRole('link', { name: /compare 2 mandis below/i })).toHaveAttribute(
      'href',
      '#quick-compare-heading',
    );
    expect(screen.queryByRole('button', { name: /reset filters/i })).not.toBeInTheDocument();

    choose(selectLabelled('State'), id(11));
    const reset = await screen.findByRole('button', { name: /reset filters/i });
    fireEvent.click(reset);
    expect(selectLabelled('State').value).toBe('');
    expect(screen.queryByRole('button', { name: /reset filters/i })).not.toBeInTheDocument();
  });

  it('renders Y-axis rupee labels and lets users inspect exact daily modal prices on the chart', async () => {
    renderApp('/dashboard', { fetchImpl: mockFetch(healthyHandlers()) });
    await screen.findByText('Synthetic Mandi A', { selector: 'h3' });
    const chartFigure = must(
      screen.getByRole('img', { name: /historical modal prices/i }).closest('figure'),
    );
    expect(chartFigure.textContent).toMatch(/₹2,350/);
    expect(chartFigure.textContent).toMatch(/₹2,100/);
    const points = chartFigure.querySelectorAll('circle');
    expect(points.length).toBe(2);
    fireEvent.click(points[0]);
    expect(within(chartFigure).getByText(/Observed 18 Mar 2024: ₹2,100/i)).toBeVisible();
  });

  it('points /compare users directly to the working Dashboard comparison', async () => {
    renderApp('/compare');
    const link = await screen.findByRole('link', {
      name: /historical chart comparison on dashboard/i,
    });
    expect(link).toHaveAttribute('href', '/dashboard#quick-compare-heading');
  });
});

describe('Saved farmer preferences and cascading filters on Dashboard (Milestone 13.6)', () => {
  it('applies signed-in saved state, district, mandi and crop defaults and clears them immediately on sign-out', async () => {
    const { service, emit } = createFakeAuth({ user: SIGNED_IN });
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/me': () => ({
          body: {
            data: {
              state: { id: id(11), name: 'SYNTHETIC STATE ONE' },
              district: { id: id(31), name: 'SYNTHETIC DISTRICT' },
              market: { id: id(201), name: 'Synthetic Mandi A' },
              commodities: [{ id: id(102), name: 'Testcrop Beta' }],
              updated_at: '2026-12-23T10:00:00.000Z',
            },
            meta: { notice: 'Your saved preferences.' },
          },
        }),
      }),
    );

    renderApp('/dashboard', { fetchImpl, auth: service });
    expect(await screen.findByText(/saved farmer preferences applied/i)).toBeVisible();
    await waitFor(() => expect(selectLabelled('State')).toHaveValue(id(11)));
    await waitFor(() => expect(selectLabelled('District')).toHaveValue(id(31)));
    await waitFor(() => expect(selectLabelled('Mandi')).toHaveValue(id(201)));
    // Saved crop is state-level only (Testcrop Beta), so Dashboard keeps mandi-level Testcrop Alpha and discloses why.
    expect(selectLabelled('Commodity')).toHaveValue(MANDI_ALPHA);
    expect(screen.getByText(/Testcrop Beta.*state-level daily records only/i)).toBeVisible();

    await waitFor(() =>
      expect(
        callsTo(fetchImpl, '/api/v1/mandi-prices/summary').some(
          (u) =>
            u.searchParams.get('state_id') === id(11) &&
            u.searchParams.get('district_id') === id(31) &&
            u.searchParams.get('market_id') === id(201),
        ),
      ).toBe(true),
    );

    // Changing State resets District and Mandi cleanly.
    choose(selectLabelled('State'), id(12));
    expect(selectLabelled('District')).toHaveValue('');
    expect(selectLabelled('Mandi')).toHaveValue('');

    // Clicking Use saved defaults restores saved preferences; signing out wipes them.
    fireEvent.click(screen.getByRole('button', { name: /use saved defaults/i }));
    await waitFor(() => expect(selectLabelled('State')).toHaveValue(id(11)));
    emit(null);
    await waitFor(() => expect(selectLabelled('State')).toHaveValue(''));
    expect(selectLabelled('District')).toHaveValue('');
    expect(selectLabelled('Mandi')).toHaveValue('');
    expect(screen.queryByText(/saved farmer preferences/i)).not.toBeInTheDocument();
  });

  it('displays unified representative daily median, quote counts, and >20% dispersion disclosure across Dashboard KPI and comparison', async () => {
    const fetchImpl = mockFetch(
      healthyHandlers({
        '/api/v1/mandi-prices/summary': () => ({
          body: summaryBody({
            summary: {
              observation_count: 3,
              market_count: 1,
              avg_modal_price: 2500,
              representative_modal_price: 1740,
              representative_min_price: 1180,
              representative_max_price: 2300,
              quote_count: 2,
              screened_outlier_count: 1,
              high_dispersion_days: 1,
              max_intraday_spread_pct: 80.65,
              high_intraday_dispersion: true,
            },
            series: [
              {
                observed_date: '2024-03-18',
                avg_modal_price: 2500,
                representative_modal_price: 1740,
                min_price: 1180,
                max_price: 2300,
                observation_count: 3,
                market_count: 1,
                quote_count: 2,
                screened_outlier_count: 1,
                spread_pct: 80.65,
                high_intraday_dispersion: true,
              },
            ],
          }),
        }),
      }),
    );

    renderApp('/dashboard', { fetchImpl });
    await screen.findByText(/Representative modal price \(median\)/i);
    expect(screen.getAllByText('₹1,740').length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByText(/Multiple lots \(>20% spread\) on 1 day\(s\) · up to 80\.65%/i),
    ).toBeVisible();
    expect(screen.getByText(/Excluded 1 anomalous quote\(s\) causally/i)).toBeVisible();
  });

  it('defaults Dashboard to Potato when signed out or without a saved crop, and to saved crop when signed in', async () => {
    const onionId = id(901);
    const potatoId = id(902);
    const wheatId = id(903);
    const customCommodities = () => ({
      body: {
        data: [
          {
            id: onionId,
            name: 'Onion',
            commodity_group: 'Vegetables',
            coverage: {
              mandi_daily: {
                observations: 200,
                first_date: '2025-01-01',
                last_date: '2026-12-22',
              },
              state_daily: { observations: 0, first_date: null, last_date: null },
              national_monthly: { observations: 0, first_date: null, last_date: null },
            },
          },
          {
            id: potatoId,
            name: 'Potato',
            commodity_group: 'Vegetables',
            coverage: {
              mandi_daily: {
                observations: 300,
                first_date: '2025-01-01',
                last_date: '2026-12-22',
              },
              state_daily: { observations: 0, first_date: null, last_date: null },
              national_monthly: { observations: 0, first_date: null, last_date: null },
            },
          },
          {
            id: wheatId,
            name: 'Wheat',
            commodity_group: 'Cereals',
            coverage: {
              mandi_daily: {
                observations: 150,
                first_date: '2025-01-01',
                last_date: '2026-12-22',
              },
              state_daily: { observations: 0, first_date: null, last_date: null },
              national_monthly: { observations: 0, first_date: null, last_date: null },
            },
          },
        ],
        pagination: { limit: 100, has_more: false, next_cursor: null },
        meta: { data_status: 'historical_snapshot', is_live: false },
      },
    });

    // Signed-out user defaults to Potato (not alphabetically Onion).
    const outFetch = mockFetch(healthyHandlers({ '/api/v1/commodities': customCommodities }));
    const { unmount } = renderApp('/dashboard', { fetchImpl: outFetch });
    await waitFor(() => expect(selectLabelled('Commodity')).toHaveValue(potatoId));
    unmount();

    // Signed-in user with no saved crop also defaults to Potato.
    const noCropAuth = createFakeAuth({ user: SIGNED_IN }).service;
    const noCropFetch = mockFetch(
      healthyHandlers({
        '/api/v1/commodities': customCommodities,
        '/api/v1/me': () => ({
          body: {
            data: {
              state: null,
              district: null,
              market: null,
              commodities: [],
              updated_at: '2026-12-23T10:00:00.000Z',
            },
            meta: { notice: 'Your saved preferences.' },
          },
        }),
      }),
    );
    const r2 = renderApp('/dashboard', { fetchImpl: noCropFetch, auth: noCropAuth });
    await waitFor(() => expect(selectLabelled('Commodity')).toHaveValue(potatoId));
    r2.unmount();

    // Signed-in user with saved crop Wheat defaults to Wheat.
    const wheatAuth = createFakeAuth({ user: SIGNED_IN }).service;
    const wheatFetch = mockFetch(
      healthyHandlers({
        '/api/v1/commodities': customCommodities,
        '/api/v1/me': () => ({
          body: {
            data: {
              state: null,
              district: null,
              market: null,
              commodities: [{ id: wheatId, name: 'Wheat' }],
              updated_at: '2026-12-23T10:00:00.000Z',
            },
            meta: { notice: 'Your saved preferences.' },
          },
        }),
      }),
    );
    renderApp('/dashboard', { fetchImpl: wheatFetch, auth: wheatAuth });
    await waitFor(() => expect(selectLabelled('Commodity')).toHaveValue(wheatId));
  });
});
