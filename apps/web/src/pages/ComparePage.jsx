import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Chip, DistrictLine, VerificationChip } from '../components/market/historical';
import { DataState } from '../components/ui/DataState';
import {
  Disclosure,
  RegistrySelect,
  SearchField,
  SegmentedControl,
} from '../components/ui/controls';
import {
  Breadcrumbs,
  Card,
  EmptyState,
  InfoBanner,
  LinkButton,
  PageHeader,
  PreviewBadge,
  UnavailableAction,
} from '../components/ui/primitives';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import {
  useCommodityCatalogue,
  useCompareMandiPrices,
  useDistricts,
  useEligibleForecastMarkets,
  useMandiForecast,
  useMarketDirectory,
  useOptionalProfile,
  useStates,
} from '../services/agri';
import {
  MAX_COMPARE_MARKETS,
  MIN_COMPARE_MARKETS,
  computeComparisonRow,
  sortComparisonRows,
} from '../services/agri/compareMandis';
import { isForecastCommodity } from '../services/agri/forecastCommodities';
import { formatCount, formatDate, formatRupees, formatWholeRupees } from '../services/agri/format';

const SORTS = [
  { value: 'gross', label: 'Highest gross' },
  { value: 'net', label: 'After entered costs' },
  { value: 'newest', label: 'Newest report' },
  { value: 'spread', label: 'Lowest spread' },
];

/** Optional separate forecast card for one mandi (never mixed into historical prices). */
function MandiForecastSnippet({ commodityId, marketId, marketName, supported }) {
  const forecastQuery = useMandiForecast(
    { commodityId, marketId, horizons: '1,3,7' },
    { enabled: Boolean(supported && commodityId && marketId) },
  );

  if (!supported) {
    return (
      <span className="font-label-xs text-label-xs text-on-surface-variant">
        Forecast unavailable for this crop
      </span>
    );
  }
  if (forecastQuery.status === 'loading') {
    return (
      <span className="font-label-xs text-label-xs text-on-surface-variant">
        Checking forecast…
      </span>
    );
  }
  if (forecastQuery.status === 'error') {
    return (
      <span className="font-label-xs text-label-xs text-on-surface-variant">
        Forecast check failed
      </span>
    );
  }
  const result = forecastQuery.data?.result;
  if (!result || result.status !== 'available' || !result.forecast) {
    return (
      <span className="font-label-xs text-label-xs text-on-surface-variant">
        No forecast (insufficient continuous history)
      </span>
    );
  }
  const pt7 =
    result.forecast.points.find((p) => p.horizon_days === 7) ??
    result.forecast.points[result.forecast.points.length - 1];
  if (!pt7) return null;
  return (
    <div className="flex flex-col gap-0.5 rounded-lg bg-tertiary-fixed/35 px-2.5 py-2 text-left">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="font-label-xs text-label-xs font-bold uppercase tracking-wide text-on-tertiary-fixed-variant">
          +{pt7.horizon_days}d estimate (not guaranteed)
        </span>
        <span className="font-label-xs text-label-xs text-on-surface-variant">
          Cutoff {formatDate(result.forecast.cutoff_date)}
        </span>
      </div>
      <div className="font-label-md text-label-md font-extrabold text-on-surface">
        {formatWholeRupees(pt7.point_price)}{' '}
        <span className="font-label-xs text-label-xs font-semibold text-on-surface-variant">
          (80% band {formatWholeRupees(pt7.lower_price)} – {formatWholeRupees(pt7.upper_price)})
        </span>
      </div>
      <Link
        to={`/forecast?commodity_id=${commodityId}&market_id=${marketId}`}
        className="font-label-xs text-label-xs font-semibold text-primary underline"
      >
        Full forecast for {marketName}
      </Link>
    </div>
  );
}

/**
 * Compare Mandis (Milestone 14.4).
 * Uses `GET /api/v1/mandi-prices/compare` with unified causal daily medians and strictly optional
 * farmer-entered transport/market fees. Retains PreviewBadge until live E2E QA completes.
 */
export function ComparePage() {
  useDocumentTitle('Compare mandis');

  const profileQuery = useOptionalProfile();
  const profile = profileQuery.status === 'ready' ? profileQuery.profile : null;

  const catalogue = useCommodityCatalogue();
  const states = useStates();

  const [commodityEdit, setCommodityEdit] = useState(/** @type {string | null} */ (null));
  const [stateId, setStateId] = useState('');
  const [districtId, setDistrictId] = useState('');
  const [marketSearch, setMarketSearch] = useState('');
  const [selectedMarkets, setSelectedMarkets] = useState(
    /** @type {Array<{ id: string, name: string, stateName: string }>} */ ([]),
  );
  const [costsByMarket, setCostsByMarket] = useState(
    /** @type {Record<string, { transport: string, marketFee: string }>} */ ({}),
  );
  const [sort, setSort] = useState(/** @type {'gross' | 'net' | 'newest' | 'spread'} */ ('gross'));
  const [showForecasts, setShowForecasts] = useState(false);

  const mandiCommodities = useMemo(
    () =>
      catalogue.status === 'ready'
        ? catalogue.data.items.filter((c) => c.coverage.mandi_daily.observations > 0)
        : [],
    [catalogue],
  );

  const profileMandiCommodity = useMemo(() => {
    if (!profile || mandiCommodities.length === 0) return null;
    const byId = new Map(mandiCommodities.map((c) => [c.id, c]));
    for (const c of profile.commodities ?? []) {
      const hit = byId.get(c.id);
      if (hit) return hit;
    }
    return null;
  }, [profile, mandiCommodities]);

  const potatoCommodity = useMemo(
    () => mandiCommodities.find((c) => c.name.trim().toLowerCase() === 'potato') ?? null,
    [mandiCommodities],
  );

  const commodityId =
    commodityEdit ??
    profileMandiCommodity?.id ??
    potatoCommodity?.id ??
    mandiCommodities[0]?.id ??
    '';
  const selectedCommodity = mandiCommodities.find((c) => c.id === commodityId) ?? null;
  const forecastSupported = selectedCommodity ? isForecastCommodity(selectedCommodity.name) : false;

  const districts = useDistricts(stateId);
  const directory = useMarketDirectory({
    stateId,
    districtId,
    q: marketSearch.trim(),
  });
  const eligibleQuery = useEligibleForecastMarkets(
    { commodityId, stateId },
    { enabled: Boolean(commodityId && forecastSupported), pageSize: 12 },
  );

  const selectedIds = selectedMarkets.map((m) => m.id);
  const compareQuery = useCompareMandiPrices({ commodityId, marketIds: selectedIds });

  const comparisonData = compareQuery.status === 'ready' ? compareQuery.data.data : null;
  const comparisonMeta = compareQuery.status === 'ready' ? compareQuery.data.meta : null;

  const computedRows = useMemo(() => {
    if (!comparisonData) return [];
    const rows = comparisonData.markets.map((item) =>
      computeComparisonRow(item, costsByMarket[item.market.id] ?? {}),
    );
    return sortComparisonRows(rows, sort);
  }, [comparisonData, costsByMarket, sort]);

  const addMarket = (/** @type {{ id: string, name: string, stateName: string }} */ m) => {
    setSelectedMarkets((prev) => {
      if (prev.length >= MAX_COMPARE_MARKETS || prev.some((x) => x.id === m.id)) return prev;
      return [...prev, m];
    });
  };

  const removeMarket = (/** @type {string} */ id) => {
    setSelectedMarkets((prev) => prev.filter((x) => x.id !== id));
  };

  const setCost = (
    /** @type {string} */ marketId,
    /** @type {'transport' | 'marketFee'} */ field,
    /** @type {string} */ value,
  ) => {
    setCostsByMarket((prev) => ({
      ...prev,
      [marketId]: {
        transport: prev[marketId]?.transport ?? '',
        marketFee: prev[marketId]?.marketFee ?? '',
        [field]: value,
      },
    }));
  };

  const commodityOptions = mandiCommodities.map((c) => ({
    value: c.id,
    label: c.name,
  }));
  const stateOptions =
    states.status === 'ready' ? states.data.items.map((s) => ({ value: s.id, label: s.name })) : [];
  const districtOptions =
    districts.status === 'ready'
      ? districts.data.items.map((d) => ({ value: d.id, label: d.name }))
      : [];

  return (
    <div className="flex flex-col gap-space-md">
      <Breadcrumbs
        items={[
          { label: 'Dashboard', to: '/dashboard' },
          { label: 'Plan' },
          { label: 'Compare mandis' },
        ]}
      />
      <PageHeader
        icon="compare_arrows"
        title="Mandi Comparison"
        subtitle="Compare 2 to 5 canonical mandis using verified daily median prices, dates, and your own optional costs."
        badge={<PreviewBadge>Preview — live data connected</PreviewBadge>}
      />

      <InfoBanner icon="history">
        All mandi prices are delayed government daily reports (not live exchange feeds). Transport
        and market fees are <strong>never</strong> guessed or pre-filled: enter your own quotes in
        INR/quintal to see an indicative net price.
      </InfoBanner>

      <Card aria-labelledby="compare-select-heading" className="flex flex-col gap-space-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="compare-select-heading"
            className="font-headline-sm text-headline-sm font-extrabold"
          >
            Select commodity and 2–5 mandis
          </h2>
          <Chip icon="list_alt">
            {selectedMarkets.length} / {MAX_COMPARE_MARKETS} selected
          </Chip>
        </div>

        <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2 lg:grid-cols-4">
          <RegistrySelect
            label="Commodity"
            placeholder={
              catalogue.status === 'ready'
                ? 'Select a commodity'
                : catalogue.status === 'error'
                  ? 'Commodities unavailable'
                  : 'Loading commodities…'
            }
            unavailable={catalogue.status !== 'ready'}
            unavailableNote={
              catalogue.status === 'error'
                ? 'Commodities could not be loaded.'
                : 'Loading commodity catalogue…'
            }
            options={commodityOptions}
            value={commodityId}
            onChange={(val) => {
              setCommodityEdit(val);
            }}
          />
          <RegistrySelect
            label="State filter"
            placeholder={
              states.status === 'ready'
                ? 'All states'
                : states.status === 'error'
                  ? 'States unavailable'
                  : 'Loading states…'
            }
            unavailable={states.status !== 'ready'}
            unavailableNote={
              states.status === 'error' ? 'States could not be loaded.' : 'Loading state registry…'
            }
            options={stateOptions}
            value={stateId}
            onChange={(val) => {
              setStateId(val);
              setDistrictId('');
            }}
          />
          <RegistrySelect
            label="District filter"
            placeholder={
              !stateId
                ? 'Choose a state first'
                : districts.status === 'ready'
                  ? 'All districts'
                  : districts.status === 'error'
                    ? 'Districts unavailable'
                    : 'Loading districts…'
            }
            unavailable={!stateId || districts.status !== 'ready'}
            unavailableNote={
              !stateId
                ? 'Choose a state first.'
                : districts.status === 'error'
                  ? 'Districts could not be loaded.'
                  : 'Loading districts…'
            }
            options={districtOptions}
            value={districtId}
            onChange={setDistrictId}
          />
          <SearchField
            label="Find a mandi"
            value={marketSearch}
            onChange={setMarketSearch}
            placeholder="Search mandi name…"
          />
        </div>

        {selectedMarkets.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2" aria-label="Selected mandis">
            {selectedMarkets.map((m) => (
              <span
                key={m.id}
                className="inline-flex min-h-[40px] items-center gap-1 rounded-full bg-primary/10 py-0.5 pl-3 pr-1 font-label-sm text-label-sm font-semibold text-primary"
              >
                <span>
                  {m.name} ({m.stateName})
                </span>
                <button
                  type="button"
                  onClick={() => removeMarket(m.id)}
                  aria-label={`Remove ${m.name}`}
                  className="inline-flex h-9 w-9 min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-full text-base font-bold leading-none hover:bg-primary/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : (
          <p className="font-label-sm text-label-sm text-on-surface-variant">
            Pick at least {MIN_COMPARE_MARKETS} mandis below to compare prices side by side.
          </p>
        )}

        <div className="grid grid-cols-1 gap-space-sm lg:grid-cols-2">
          <div className="flex flex-col gap-2 rounded-xl bg-surface-container-low p-space-sm">
            <span className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
              Directory matches (click to add)
            </span>
            {directory.status === 'loading' ? (
              <p className="font-label-sm text-label-sm text-on-surface-variant">Loading mandis…</p>
            ) : directory.items.length === 0 ? (
              <p className="font-label-sm text-label-sm text-on-surface-variant">
                No canonical mandis match the current filter.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {directory.items.slice(0, 12).map((m) => {
                  const chosen = selectedIds.includes(m.id);
                  const full = selectedIds.length >= MAX_COMPARE_MARKETS && !chosen;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      disabled={chosen || full}
                      onClick={() => addMarket({ id: m.id, name: m.name, stateName: m.state.name })}
                      className={`rounded-lg px-2.5 py-1.5 font-label-xs text-label-xs font-semibold transition-colors ${
                        chosen
                          ? 'bg-primary text-on-primary'
                          : full
                            ? 'cursor-not-allowed bg-surface-container text-on-surface-variant opacity-60'
                            : 'bg-surface-container-lowest text-on-surface shadow-sm hover:bg-primary/10'
                      }`}
                    >
                      {chosen ? '✓ ' : '+ '}
                      {m.name} ({m.district?.name ?? m.state.name})
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {forecastSupported ? (
            <div className="flex flex-col gap-2 rounded-xl bg-surface-container-low p-space-sm">
              <span className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                Forecast-ready {selectedCommodity?.name} mandis (quick add)
              </span>
              {eligibleQuery.status === 'loading' ? (
                <p className="font-label-sm text-label-sm text-on-surface-variant">
                  Loading forecast-ready mandis…
                </p>
              ) : eligibleQuery.status === 'error' ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-error-container/40 px-3 py-2 font-label-sm text-label-sm text-on-error-container"
                >
                  <span>
                    {eligibleQuery.reason ||
                      'Could not load forecast-ready mandis. Your filters and selected mandis are kept.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => eligibleQuery.retry()}
                    className="min-h-[36px] shrink-0 rounded-lg bg-surface-container-lowest px-3 font-label-xs text-label-xs font-bold text-on-surface shadow-sm hover:bg-surface-container-high"
                  >
                    Retry
                  </button>
                </div>
              ) : eligibleQuery.status === 'unavailable' ? (
                <p className="font-label-sm text-label-sm text-on-surface-variant">
                  Forecast-ready mandis will load once a supported crop is selected.
                </p>
              ) : eligibleQuery.items.length === 0 ? (
                <p className="font-label-sm text-label-sm text-on-surface-variant">
                  No forecast-ready mandis in the selected state filter.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {eligibleQuery.items.slice(0, 8).map((item) => {
                    const m = item.market;
                    const chosen = selectedIds.includes(m.id);
                    const full = selectedIds.length >= MAX_COMPARE_MARKETS && !chosen;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={chosen || full}
                        onClick={() =>
                          addMarket({ id: m.id, name: m.name, stateName: m.state.name })
                        }
                        className={`rounded-lg px-2.5 py-1.5 font-label-xs text-label-xs font-semibold transition-colors ${
                          chosen
                            ? 'bg-primary text-on-primary'
                            : full
                              ? 'cursor-not-allowed bg-surface-container text-on-surface-variant opacity-60'
                              : 'bg-surface-container-lowest text-on-surface shadow-sm hover:bg-primary/10'
                        }`}
                      >
                        {chosen ? '✓ ' : '+ '}
                        {m.name} ({m.state.name})
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}
        </div>
      </Card>

      {selectedMarkets.length >= MIN_COMPARE_MARKETS ? (
        <DataState state={compareQuery} icon="compare_arrows">
          {() => {
            if (!comparisonData) return null;
            const c = comparisonData.comparison;
            return (
              <div className="flex flex-col gap-space-md">
                {c.mixed_units ? (
                  <InfoBanner icon="warning">
                    <strong>Mixed units or unit bases detected.</strong> Cross-mandi price spread is
                    withheld so incompatible units are never compared numerically.
                  </InfoBanner>
                ) : null}
                {c.dates_differ_over_3d ? (
                  <InfoBanner icon="schedule">
                    <strong>These prices are from different reporting days</strong> (
                    {formatDate(c.oldest_observed_date)} to {formatDate(c.newest_observed_date)},{' '}
                    {formatCount(c.date_span_days)} days apart). Compare carefully before acting.
                  </InfoBanner>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-space-sm">
                  <div className="flex flex-wrap gap-2">
                    <Chip icon="inventory_2">{comparisonData.commodity.name}</Chip>
                    {c.unit_compatible && c.price_spread_inr !== null ? (
                      <Chip icon="swap_vert">
                        Gross spread: {formatRupees(c.price_spread_inr)} ({c.price_spread_pct ?? 0}
                        %)
                      </Chip>
                    ) : null}
                    {comparisonMeta?.freshness?.tier === 'fresh_api_updates' ? (
                      <Chip icon="history">Delayed daily reports (not live)</Chip>
                    ) : (
                      <Chip icon="history">Historical snapshot (not live)</Chip>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex cursor-pointer items-center gap-2 font-label-sm text-label-sm font-semibold text-on-surface">
                      <input
                        type="checkbox"
                        checked={showForecasts}
                        onChange={(e) => setShowForecasts(e.target.checked)}
                        className="h-4 w-4 accent-primary"
                      />
                      Show separate forecast estimates
                    </label>
                  </div>
                </div>

                <SegmentedControl
                  label="Sort mandis by"
                  name="compare-sort"
                  options={SORTS}
                  value={sort}
                  onChange={(v) => setSort(/** @type {any} */ (v))}
                  compact
                />

                {/* Desktop table */}
                <Card className="hidden overflow-x-auto lg:block">
                  <table className="w-full min-w-[780px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-outline-variant/40 font-label-xs text-label-xs uppercase tracking-wider text-on-surface-variant">
                        <th className="py-2 pr-3">Mandi</th>
                        <th className="py-2 pr-3">Daily median (gross)</th>
                        <th className="py-2 pr-3">Observed date & freshness</th>
                        <th className="py-2 pr-3">
                          <div>Farmer-entered costs (INR/qtl)</div>
                          <div className="font-normal normal-case tracking-normal text-on-surface-variant">
                            Your estimate, not verified market charges
                          </div>
                        </th>
                        <th className="py-2 pr-3">Indicative net</th>
                        {showForecasts ? <th className="py-2">Forecast (separate)</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {computedRows.map((row) => {
                        const lp = row.item.latest_price;
                        return (
                          <tr
                            key={row.marketId}
                            className="border-b border-outline-variant/20 align-top last:border-b-0"
                          >
                            <td className="py-3 pr-3">
                              <div className="font-label-lg text-label-lg font-extrabold text-on-surface">
                                {row.marketName}
                              </div>
                              <DistrictLine
                                district={row.item.market.district}
                                district_status={row.item.market.district_status}
                                source_district_label={row.item.market.source_district_label}
                              />
                              <div className="mt-1">
                                <VerificationChip status={row.item.market.verification_status} />
                              </div>
                            </td>
                            <td className="py-3 pr-3">
                              {lp ? (
                                <div className="flex flex-col gap-1">
                                  <span className="font-headline-sm text-headline-sm font-extrabold text-primary">
                                    {formatRupees(lp.representative_modal_price)}
                                  </span>
                                  <span className="font-label-xs text-label-xs text-on-surface-variant">
                                    {lp.price_currency}/{lp.price_unit} ·{' '}
                                    {formatCount(lp.quote_count)}{' '}
                                    {lp.quote_count === 1 ? 'quote' : 'quotes'}
                                  </span>
                                  <span className="font-label-xs text-label-xs text-on-surface-variant">
                                    Range: {formatRupees(lp.min_price)}–{formatRupees(lp.max_price)}
                                  </span>
                                  {lp.high_intraday_dispersion ? (
                                    <Chip icon="warning" tone="caution">
                                      &gt;20% spread ({lp.spread_pct}%)
                                    </Chip>
                                  ) : null}
                                </div>
                              ) : (
                                <Chip icon="event_busy" tone="caution">
                                  No recent price
                                </Chip>
                              )}
                            </td>
                            <td className="py-3 pr-3">
                              {lp ? (
                                <div className="flex flex-col gap-1">
                                  <span className="font-label-md text-label-md font-bold text-on-surface">
                                    {formatDate(lp.observed_date)}
                                  </span>
                                  <span className="font-label-xs text-label-xs text-on-surface-variant">
                                    {lp.days_behind_newest === 0
                                      ? 'Newest in selection'
                                      : `${formatCount(lp.days_behind_newest)}d behind newest`}
                                  </span>
                                  {lp.stale_over_60d ? (
                                    <Chip icon="schedule" tone="caution">
                                      Over 60 days old
                                    </Chip>
                                  ) : null}
                                </div>
                              ) : (
                                <span className="font-label-xs text-label-xs text-on-surface-variant">
                                  No observation for this crop
                                </span>
                              )}
                            </td>
                            <td className="py-3 pr-3">
                              <div className="flex flex-col gap-2">
                                <label className="flex flex-col gap-0.5 font-label-xs text-label-xs text-on-surface-variant">
                                  Transport (INR/qtl)
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    min="0"
                                    max="5000"
                                    step="0.01"
                                    aria-label={`Transport cost for ${row.marketName}`}
                                    placeholder="Optional"
                                    value={costsByMarket[row.marketId]?.transport ?? ''}
                                    onChange={(e) =>
                                      setCost(row.marketId, 'transport', e.target.value)
                                    }
                                    className="w-32 rounded-lg bg-surface-container-low px-2.5 py-1.5 font-label-sm text-label-sm text-on-surface"
                                  />
                                </label>
                                <label className="flex flex-col gap-0.5 font-label-xs text-label-xs text-on-surface-variant">
                                  Market / fees (INR/qtl)
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    min="0"
                                    max="5000"
                                    step="0.01"
                                    aria-label={`Market fees for ${row.marketName}`}
                                    placeholder="Optional"
                                    value={costsByMarket[row.marketId]?.marketFee ?? ''}
                                    onChange={(e) =>
                                      setCost(row.marketId, 'marketFee', e.target.value)
                                    }
                                    className="w-32 rounded-lg bg-surface-container-low px-2.5 py-1.5 font-label-sm text-label-sm text-on-surface"
                                  />
                                </label>
                                {row.costError ? (
                                  <span
                                    role="alert"
                                    className="font-label-xs text-label-xs font-semibold text-error"
                                  >
                                    {row.costError}
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td className="py-3 pr-3">
                              {row.netPrice !== null ? (
                                <div className="flex flex-col gap-0.5">
                                  <span className="font-headline-sm text-headline-sm font-extrabold text-on-surface">
                                    {formatWholeRupees(row.netPrice)}
                                  </span>
                                  <span className="font-label-xs text-label-xs text-on-surface-variant">
                                    {row.hasEnteredCosts
                                      ? `Gross − ${formatRupees(row.totalEnteredCosts)} entered costs`
                                      : 'No costs entered (gross shown)'}
                                  </span>
                                </div>
                              ) : (
                                <span className="font-label-xs text-label-xs text-on-surface-variant">
                                  —
                                </span>
                              )}
                            </td>
                            {showForecasts ? (
                              <td className="py-3">
                                <MandiForecastSnippet
                                  commodityId={commodityId}
                                  marketId={row.marketId}
                                  marketName={row.marketName}
                                  supported={forecastSupported}
                                />
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </Card>

                {/* Mobile cards */}
                <div className="flex flex-col gap-space-sm lg:hidden">
                  {computedRows.map((row) => {
                    const lp = row.item.latest_price;
                    return (
                      <Card key={row.marketId} className="flex flex-col gap-3">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <h3 className="font-headline-sm text-headline-sm font-extrabold text-on-surface">
                              {row.marketName}
                            </h3>
                            <DistrictLine
                              district={row.item.market.district}
                              district_status={row.item.market.district_status}
                              source_district_label={row.item.market.source_district_label}
                            />
                          </div>
                          {lp ? (
                            <span className="font-headline-sm text-headline-sm font-extrabold text-primary">
                              {formatRupees(lp.representative_modal_price)}
                            </span>
                          ) : (
                            <Chip icon="event_busy" tone="caution">
                              No recent price
                            </Chip>
                          )}
                        </div>
                        {lp ? (
                          <div className="flex flex-wrap gap-2 font-label-xs text-label-xs">
                            <Chip icon="event">{formatDate(lp.observed_date)}</Chip>
                            <Chip icon="receipt_long">
                              {formatCount(lp.quote_count)}{' '}
                              {lp.quote_count === 1 ? 'quote' : 'quotes'}
                            </Chip>
                            {lp.high_intraday_dispersion ? (
                              <Chip icon="warning" tone="caution">
                                &gt;20% spread ({lp.spread_pct}%)
                              </Chip>
                            ) : null}
                            {lp.stale_over_60d ? (
                              <Chip icon="schedule" tone="caution">
                                Over 60 days old
                              </Chip>
                            ) : null}
                          </div>
                        ) : null}
                        <div className="flex flex-col gap-1.5">
                          <span className="font-label-xs text-label-xs font-semibold text-on-surface-variant">
                            Farmer-entered cost estimates (not verified market charges)
                          </span>
                          <div className="grid grid-cols-2 gap-2">
                            <label className="flex flex-col gap-1 font-label-xs text-label-xs text-on-surface-variant">
                              Transport (INR/qtl)
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                max="5000"
                                step="0.01"
                                aria-label={`Transport cost (mobile) for ${row.marketName}`}
                                placeholder="Optional"
                                value={costsByMarket[row.marketId]?.transport ?? ''}
                                onChange={(e) => setCost(row.marketId, 'transport', e.target.value)}
                                className="min-h-[44px] w-full rounded-lg bg-surface-container-low px-2.5 font-label-sm text-label-sm text-on-surface"
                              />
                            </label>
                            <label className="flex flex-col gap-1 font-label-xs text-label-xs text-on-surface-variant">
                              Market fees (INR/qtl)
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                max="5000"
                                step="0.01"
                                aria-label={`Market fees (mobile) for ${row.marketName}`}
                                placeholder="Optional"
                                value={costsByMarket[row.marketId]?.marketFee ?? ''}
                                onChange={(e) => setCost(row.marketId, 'marketFee', e.target.value)}
                                className="min-h-[44px] w-full rounded-lg bg-surface-container-low px-2.5 font-label-sm text-label-sm text-on-surface"
                              />
                            </label>
                          </div>
                        </div>
                        {row.costError ? (
                          <span
                            role="alert"
                            className="font-label-xs text-label-xs font-semibold text-error"
                          >
                            {row.costError}
                          </span>
                        ) : null}
                        <div className="flex items-baseline justify-between rounded-xl bg-surface-container-low px-3 py-2">
                          <span className="font-label-xs text-label-xs text-on-surface-variant">
                            {row.hasEnteredCosts
                              ? 'Indicative net (after entered costs)'
                              : 'Gross price (no costs entered)'}
                          </span>
                          <span className="font-label-lg text-label-lg font-extrabold text-on-surface">
                            {row.netPrice !== null ? formatWholeRupees(row.netPrice) : '—'}
                          </span>
                        </div>
                        {showForecasts ? (
                          <MandiForecastSnippet
                            commodityId={commodityId}
                            marketId={row.marketId}
                            marketName={row.marketName}
                            supported={forecastSupported}
                          />
                        ) : null}
                      </Card>
                    );
                  })}
                </div>
              </div>
            );
          }}
        </DataState>
      ) : (
        <Card>
          <EmptyState
            icon="compare_arrows"
            title="Select at least 2 mandis"
            message="Choose a commodity and add 2 to 5 canonical mandis above to compare their latest verified daily medians, reporting dates, spreads, and your own optional transport or market fees."
          />
        </Card>
      )}

      <Disclosure title="Assumptions & disclosures" icon="rule">
        <p>
          Prices shown are causal daily medians (`PERCENTILE_CONT(0.5)`, INR 100–15,000/qtl) across
          government daily reports, never live exchange feeds. Based only on the transport and
          market fees you enter; spoilage, loading, and unentered fees are not included. Forecasts
          are statistical estimates with 80% historical error bands — never guaranteed selling
          prices.
        </p>
      </Disclosure>

      <div className="flex flex-wrap gap-space-sm">
        <LinkButton to="/dashboard#quick-compare-heading" icon="dashboard">
          Historical chart comparison on Dashboard
        </LinkButton>
      </div>

      <div className="mx-auto grid w-full max-w-2xl grid-cols-1 gap-space-sm sm:grid-cols-2">
        <UnavailableAction
          icon="local_shipping"
          reason="Booking and rate locking are not available. No freight service is connected."
        >
          Lock rate and route
        </UnavailableAction>
        <UnavailableAction
          icon="pie_chart"
          variant="tonal"
          reason="Splitting a lot needs the allocation engine."
        >
          Split allocation
        </UnavailableAction>
      </div>
    </div>
  );
}
