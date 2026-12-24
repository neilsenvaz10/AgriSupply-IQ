import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ForecastChart } from '../components/market/ForecastChart';
import {
  Chip,
  DistrictLine,
  HistoricalBadge,
  LoadMore,
  VerificationChip,
} from '../components/market/historical';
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
  SkeletonCard,
  UnavailableAction,
} from '../components/ui/primitives';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import {
  useCommodityCatalogue,
  useCoverage,
  useDistricts,
  useEligibleForecastMarkets,
  useMandiForecast,
  useMarketDetail,
  useMarketDirectory,
  useOptionalProfile,
  useStates,
} from '../services/agri';
import { formatCount, formatDate, formatRupees, formatWholeRupees } from '../services/agri/format';
import {
  FORECAST_COMMODITY_LABEL,
  isForecastCommodity,
} from '../services/agri/forecastCommodities';
import { useAuth } from '../services/auth/context';

const DATASET_CUTOFF_ISO = '2025-06-11';

const HORIZONS = [
  { value: '1', label: '1-day', caption: 'ahead' },
  { value: '3', label: '3-day', caption: 'ahead' },
  { value: '7', label: '7-day', caption: 'trajectory' },
];

/** Delays server-side mandi search until typing pauses. */
function useDebounced(value, delayMs = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** @param {Record<string, unknown>} obj @param {string} key */
const hasOwn = (obj, key) => Object.hasOwn(obj, key);

/** Formats unit metadata without claiming unverified source units. */
function formatUnitLabel(unit) {
  if (!unit || !unit.price_unit) return 'INR / quintal';
  const currency = unit.price_currency ?? 'INR';
  const basisNote =
    unit.unit_basis === 'assumed_from_documentation'
      ? 'assumed from documentation'
      : unit.unit_basis;
  return `${currency} / ${unit.price_unit} (${basisNote})`;
}

/** Explains a baseline model in plain language without inventing claims. */
function describeBaseline(modelId) {
  if (modelId === 'rolling_7d_median') {
    return '7-day typical modal price (rolling median baseline)';
  }
  return 'Latest observed modal price (persistence baseline)';
}

/** Translates technical API unavailable codes into farmer-friendly text while keeping the API reason. */
function explainUnavailable(result) {
  const reason = String(result.reason ?? '');
  const elig = result.eligibility ?? {};
  if (!elig.supported_commodity || reason.includes('commodity_not_supported')) {
    return `Forecasts currently cover ${FORECAST_COMMODITY_LABEL} only, the crops with enough continuous daily price history for short-term forecasts.`;
  }
  if (reason.includes('excessive_gap')) {
    const maxGap = elig.max_gap_days ?? 'many';
    const maxAllowed = elig.max_gap_days_allowed ?? 31;
    const ended = result.actuals?.last_observed_date
      ? ` The last observed price date is ${formatDate(result.actuals.last_observed_date)}.`
      : '';
    return `This mandi has a reporting gap of ${formatCount(maxGap)} days (above the ${formatCount(maxAllowed)}-day maximum), such as a multi-month pause before an isolated daily batch.${ended} Because continuous daily history is broken, a short-term forecast is not reliable here.`;
  }
  if (reason.includes('mixed_units') || reason.includes('unsupported_unit')) {
    return 'The historical records for this mandi use mixed or unsupported price units, so they cannot be combined into a forecast.';
  }
  if (
    reason.includes('insufficient_history') ||
    reason.includes('sparse_coverage') ||
    reason.includes('insufficient_backtest') ||
    reason.includes('insufficient_calibration') ||
    reason.includes('stale_cutoff')
  ) {
    return `This mandi has ${formatCount(elig.observed_days ?? 0)} clean observed days (${Math.round((elig.coverage_ratio ?? 0) * 100)}% span coverage), which does not meet the minimum ${formatCount(elig.min_observed_days_required ?? 365)} continuous daily records needed to verify accuracy reliably.`;
  }
  return 'A forecast cannot be generated for this commodity and mandi.';
}

/** AI Price Forecasting (Stitch: ai_price_forecasting), connected to `GET /api/v1/forecasts/mandi`. */
export function ForecastPage() {
  useDocumentTitle('Price forecasting');
  const [searchParams] = useSearchParams();
  const initialCommodityParam = searchParams.get('commodity_id') ?? '';
  const initialMarketParam = searchParams.get('market_id') ?? '';
  const hasUrlPreset = Boolean(initialCommodityParam || initialMarketParam);

  const auth = useAuth();
  const profileQuery = useOptionalProfile();
  const profile = profileQuery.status === 'ready' ? profileQuery.profile : null;

  const [dismissProfileDefaults, setDismissProfileDefaults] = useState(false);
  const [filterEdits, setFilterEdits] = useState(
    /** @type {{ commodityId?: string, stateId?: string, districtId?: string, marketId?: string, marketSearch?: string }} */ ({}),
  );
  const [horizon, setHorizon] = useState('7');
  const [discoveryStateId, setDiscoveryStateId] = useState('');
  const [discoverySearch, setDiscoverySearch] = useState('');
  const discoveryQueryText = useDebounced(discoverySearch.trim());

  const useDefaults = Boolean(profile && !hasUrlPreset && !dismissProfileDefaults);
  const stateId = hasOwn(filterEdits, 'stateId')
    ? (filterEdits.stateId ?? '')
    : useDefaults
      ? (profile?.state?.id ?? '')
      : '';
  const districtId = hasOwn(filterEdits, 'districtId')
    ? (filterEdits.districtId ?? '')
    : useDefaults && !hasOwn(filterEdits, 'stateId')
      ? (profile?.district?.id ?? '')
      : '';
  const marketId = hasOwn(filterEdits, 'marketId')
    ? (filterEdits.marketId ?? '')
    : initialMarketParam ||
      (useDefaults && !hasOwn(filterEdits, 'stateId') && !hasOwn(filterEdits, 'districtId')
        ? (profile?.market?.id ?? '')
        : '');
  const marketSearch = filterEdits.marketSearch ?? '';
  const searchQuery = useDebounced(marketSearch.trim());

  const coverage = useCoverage();
  const catalogue = useCommodityCatalogue();
  const states = useStates();
  const districts = useDistricts(stateId);
  const directory = useMarketDirectory({ stateId, districtId, q: searchQuery });
  const inDirectory = directory.items.some((m) => m.id === marketId);
  const marketDetailQuery = useMarketDetail(
    marketId && directory.status === 'ready' && !inDirectory ? marketId : '',
  );
  const mandiCommodities = useMemo(
    () =>
      catalogue.status === 'ready'
        ? catalogue.data.items.filter((c) => c.coverage.mandi_daily.observations > 0)
        : [],
    [catalogue],
  );

  const potatoCommodity = useMemo(
    () => mandiCommodities.find((c) => c.name.trim().toLowerCase() === 'potato') ?? null,
    [mandiCommodities],
  );

  // Default to the farmer's first saved forecastable crop, otherwise Potato (the crop with the most
  // forecast-ready markets), otherwise the first crop with mandi data.
  const savedForecastableCrop = useMemo(() => {
    const mandiIds = new Set(mandiCommodities.map((c) => c.id));
    return (
      (profile?.commodities ?? []).find((c) => mandiIds.has(c.id) && isForecastCommodity(c.name)) ??
      null
    );
  }, [profile, mandiCommodities]);
  const defaultCommodityId =
    savedForecastableCrop?.id ?? potatoCommodity?.id ?? mandiCommodities[0]?.id ?? '';
  const selectedCommodityId = hasOwn(filterEdits, 'commodityId')
    ? (filterEdits.commodityId ?? '')
    : initialCommodityParam || defaultCommodityId;
  const commodityId = selectedCommodityId || defaultCommodityId;
  const selectedCommodity = mandiCommodities.find((c) => c.id === commodityId) ?? null;
  const forecastCropName = selectedCommodity?.name ?? 'Potato';

  // The forecast-ready directory follows the SELECTED crop (the API would otherwise answer with
  // Potato). It waits until the crop is known so it never flashes another crop's list.
  const eligibleMarketsQuery = useEligibleForecastMarkets(
    { commodityId, stateId: discoveryStateId, q: discoveryQueryText },
    { enabled: Boolean(commodityId) },
  );

  const profileSavedCrops = useMemo(() => profile?.commodities ?? [], [profile]);
  // A saved crop with mandi data that cannot be forecast yet (shown only when none can).
  const firstSavedNonPotatoMandiCrop = useMemo(() => {
    if (savedForecastableCrop || profileSavedCrops.length === 0) return null;
    const mandiIds = new Set(mandiCommodities.map((c) => c.id));
    return profileSavedCrops.find((c) => mandiIds.has(c.id)) ?? null;
  }, [savedForecastableCrop, profileSavedCrops, mandiCommodities]);

  const commodityOptions = useMemo(
    () =>
      mandiCommodities.map((c) => ({
        value: c.id,
        label: isForecastCommodity(c.name)
          ? `${c.name} (forecast-ready markets available)`
          : `${c.name} (forecast not available yet)`,
      })),
    [mandiCommodities],
  );

  const stateOptions = useMemo(
    () =>
      states.status === 'ready'
        ? states.data.items.map((s) => ({ value: s.id, label: s.name }))
        : [],
    [states],
  );

  const districtOptions = useMemo(
    () =>
      districts.status === 'ready'
        ? districts.data.items.map((d) => ({ value: d.id, label: d.name }))
        : [],
    [districts],
  );

  const selectedMarket = useMemo(() => {
    const eligibleMatch =
      eligibleMarketsQuery.items.find((item) => item.market.id === marketId) ?? null;
    const profileFallback =
      profile?.market?.id === marketId
        ? {
            id: profile.market.id,
            name: profile.market.name,
            state: profile.state ?? { id: stateId, name: '' },
            district: profile.district ?? null,
            district_status: profile.district ? 'resolved' : 'unresolved',
            source_district_label: null,
            verification_status: 'unverified',
          }
        : null;
    return (
      directory.items.find((m) => m.id === marketId) ??
      (marketDetailQuery.status === 'ready' ? marketDetailQuery.data : null) ??
      (eligibleMatch
        ? {
            id: eligibleMatch.market.id,
            name: eligibleMatch.market.name,
            state: eligibleMatch.market.state,
            district: eligibleMatch.market.district ?? null,
            district_status: eligibleMatch.market.district_status,
            source_district_label: null,
            verification_status: eligibleMatch.market.verification_status,
          }
        : null) ??
      profileFallback
    );
  }, [
    directory.items,
    eligibleMarketsQuery.items,
    marketDetailQuery.data,
    marketDetailQuery.status,
    marketId,
    profile,
    stateId,
  ]);

  const marketOptions = useMemo(() => {
    const options =
      directory.status === 'ready'
        ? directory.items.map((m) => ({
            value: m.id,
            label: stateId ? m.name : `${m.name} (${m.state.name})`,
          }))
        : [];
    if (marketId && selectedMarket && !options.some((o) => o.value === marketId)) {
      options.unshift({
        value: selectedMarket.id,
        label:
          stateId || !selectedMarket.state?.name
            ? selectedMarket.name
            : `${selectedMarket.name} (${selectedMarket.state.name})`,
      });
    }
    return options;
  }, [directory.status, directory.items, stateId, marketId, selectedMarket]);

  const forecastQuery = useMandiForecast(
    {
      commodityId,
      marketId,
      horizons: '1,3,7',
      windowDays: 90,
    },
    {
      enabled: Boolean(commodityId && marketId),
      unavailableReason:
        'Select a commodity and a mandi on the left to view its 1- to 7-day forecast.',
    },
  );

  const cov = coverage.status === 'ready' ? coverage.data.coverage : null;
  const freshness = cov?.freshness ?? null;
  const continuousArchiveEnd =
    freshness?.historical_last_date ??
    cov?.granularities?.mandi_daily?.last_date ??
    DATASET_CUTOFF_ISO;
  // Official OGD daily records that extend the archive. Whether a given mandi's series is continuous
  // across both is decided per mandi (its own cutoff and regime are shown with its forecast).
  const hasApiUpdates = Boolean(
    freshness?.has_verified_api_updates &&
    freshness?.api_last_date &&
    freshness.api_last_date !== continuousArchiveEnd,
  );
  const apiUpdatesThrough = hasApiUpdates ? freshness?.api_last_date : null;

  const activeResult = forecastQuery.status === 'ready' ? forecastQuery.data.result : null;
  const activeCutoff =
    activeResult?.forecast?.cutoff_date ??
    activeResult?.actuals?.last_observed_date ??
    continuousArchiveEnd;
  const todayIso = new Date().toISOString().slice(0, 10);
  const candidateStates = eligibleMarketsQuery.meta?.candidate_states ?? [];

  const hasSavedPrefs = Boolean(
    profile &&
    (profile.state || profile.district || profile.market || profileSavedCrops.length > 0),
  );
  const usingCustomEdits = Object.keys(filterEdits).length > 0 || dismissProfileDefaults;

  return (
    <div className="flex flex-col gap-space-md">
      <Breadcrumbs
        items={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Price forecasting' }]}
      />
      <PageHeader
        icon="query_stats"
        title="AI Price Forecasting"
        subtitle="1- to 7-day historical-cutoff modal price estimate for one mandi, shown alongside recent actual observations and an 80% historical error band."
        badge={
          <>
            <HistoricalBadge>Historical cutoff · not live</HistoricalBadge>
            <Chip icon="event">Archive ends {formatDate(continuousArchiveEnd)}</Chip>
            {apiUpdatesThrough ? (
              <Chip icon="sync">OGD daily updates through {formatDate(apiUpdatesThrough)}</Chip>
            ) : null}
            <Chip icon="eco">Potato, Onion &amp; Wheat · 1, 3 &amp; 7 days</Chip>
          </>
        }
      />

      <InfoBanner icon="info">
        <strong className="font-bold">Important historical disclosure:</strong> The historical mandi
        archive ends on <strong className="font-bold">{formatDate(continuousArchiveEnd)}</strong>
        {apiUpdatesThrough
          ? `; official OGD daily records extend it to ${formatDate(apiUpdatesThrough)} for mandis that report continuously`
          : ''}
        . Any forecast here is a statistical estimate anchored to the selected mandi’s own data
        cutoff (<strong className="font-bold">{formatDate(activeCutoff)}</strong>) —{' '}
        <strong className="font-bold">not a live market quote</strong>,{' '}
        <strong className="font-bold">
          not a future prediction when target dates are in the past
        </strong>
        , and <strong className="font-bold">not a guaranteed selling price</strong>. Missing
        calendar days are never interpolated.
      </InfoBanner>

      <div className="grid grid-cols-1 gap-space-md lg:grid-cols-12">
        <div className="flex flex-col gap-space-md lg:col-span-4">
          <Card aria-labelledby="selection-heading" className="flex flex-col gap-space-sm">
            <h2 id="selection-heading" className="font-headline-sm text-headline-sm font-extrabold">
              Selection
            </h2>

            {auth.status === 'signed-in' ? (
              <div className="flex flex-col gap-1.5 rounded-xl bg-surface-container-low p-space-sm font-label-xs text-label-xs text-on-surface-variant">
                {profileQuery.status === 'loading' ? (
                  <span>Checking your saved farmer preferences…</span>
                ) : profileQuery.status === 'error' ? (
                  <span>
                    Saved preferences could not be loaded right now; using public forecasting
                    defaults.
                  </span>
                ) : hasSavedPrefs ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-on-surface">
                        {useDefaults && !usingCustomEdits
                          ? 'Saved farmer preferences applied'
                          : 'Saved farmer preferences'}
                      </span>
                      <Link to="/profile" className="font-bold text-primary underline">
                        Edit in Profile
                      </Link>
                    </div>
                    <span>
                      {[profile?.state?.name, profile?.district?.name, profile?.market?.name]
                        .filter(Boolean)
                        .join(' · ') || 'Crops saved without a default location'}
                    </span>
                    {firstSavedNonPotatoMandiCrop ? (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <span>
                          Your saved crop ({firstSavedNonPotatoMandiCrop.name}) cannot be forecast
                          yet (forecasts cover {FORECAST_COMMODITY_LABEL}); defaulting to Potato.
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setFilterEdits((prev) => ({
                              ...prev,
                              commodityId: firstSavedNonPotatoMandiCrop.id,
                            }))
                          }
                          className="rounded-lg bg-surface-container-high px-2.5 py-1 font-bold text-on-surface"
                        >
                          Check {firstSavedNonPotatoMandiCrop.name} eligibility
                        </button>
                      </div>
                    ) : null}
                    {usingCustomEdits ? (
                      <div>
                        <button
                          type="button"
                          onClick={() => {
                            setDismissProfileDefaults(false);
                            setFilterEdits({});
                          }}
                          className="rounded-lg bg-primary-fixed px-2.5 py-1 font-bold text-on-primary-fixed"
                        >
                          Use saved defaults
                        </button>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <span>
                    No saved location in{' '}
                    <Link to="/profile" className="font-bold text-primary underline">
                      Profile
                    </Link>{' '}
                    yet — pick any state, district and mandi below.
                  </span>
                )}
              </div>
            ) : null}

            {catalogue.status === 'error' ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-error-container p-space-sm font-label-xs text-label-xs text-on-error-container"
              >
                <span>Could not load commodities: {catalogue.reason}</span>
                <button
                  type="button"
                  onClick={catalogue.retry}
                  className="min-h-[36px] rounded-lg bg-on-error-container px-space-sm font-bold text-error-container"
                >
                  Retry
                </button>
              </div>
            ) : null}

            <RegistrySelect
              label="Commodity"
              placeholder={
                catalogue.status === 'ready' ? 'Select a commodity' : 'Loading commodities…'
              }
              unavailable={catalogue.status !== 'ready'}
              options={commodityOptions}
              value={commodityId}
              onChange={(value) => setFilterEdits((prev) => ({ ...prev, commodityId: value }))}
            />
            <p className="font-label-xs text-label-xs text-on-surface-variant">
              Forecasts cover {FORECAST_COMMODITY_LABEL}, the crops with markets passing the
              continuity checks; other commodities report an unavailable explanation.
            </p>

            <RegistrySelect
              label="State (optional filter)"
              placeholder={states.status === 'ready' ? 'All states' : 'Loading states…'}
              unavailable={states.status !== 'ready'}
              options={stateOptions}
              value={stateId}
              onChange={(value) => {
                setFilterEdits((prev) => ({
                  ...prev,
                  stateId: value,
                  districtId: '',
                  marketId: '',
                }));
              }}
            />

            <RegistrySelect
              label="District (optional filter)"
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
              options={districtOptions}
              value={districtId}
              onChange={(value) => {
                setFilterEdits((prev) => ({
                  ...prev,
                  districtId: value,
                  marketId: '',
                }));
              }}
            />

            <SearchField
              label="Search mandis"
              placeholder="Search mandi by name (e.g. Kalipur, Ajuha)…"
              value={marketSearch}
              onChange={(value) => {
                setFilterEdits((prev) => ({
                  ...prev,
                  marketSearch: value,
                  marketId: '',
                }));
              }}
              hint="Filter the mandi list by name across India or within the chosen state/district."
            />

            <RegistrySelect
              label="Market"
              placeholder={
                directory.status === 'ready'
                  ? marketOptions.length === 0
                    ? 'No matching mandis'
                    : 'Select a market'
                  : directory.status === 'error'
                    ? 'Markets could not be loaded'
                    : 'Loading markets…'
              }
              unavailable={directory.status !== 'ready' || marketOptions.length === 0}
              options={marketOptions}
              value={marketId}
              onChange={(value) => setFilterEdits((prev) => ({ ...prev, marketId: value }))}
            />

            {directory.status === 'error' ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-error-container p-space-sm font-label-xs text-label-xs text-on-error-container"
              >
                <span>Could not load markets: {directory.reason}</span>
                <button
                  type="button"
                  onClick={directory.retry}
                  className="min-h-[36px] rounded-lg bg-on-error-container px-space-sm font-bold text-error-container"
                >
                  Retry markets
                </button>
              </div>
            ) : directory.status === 'ready' ? (
              <LoadMore pager={directory} noun="mandis" align="start" />
            ) : null}

            {selectedMarket ? (
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-surface-container-low p-space-sm font-label-xs text-label-xs text-on-surface-variant">
                <span className="font-bold text-on-surface">{selectedMarket.name}</span>
                {selectedMarket.state?.name ? <span>· {selectedMarket.state.name} ·</span> : null}
                <DistrictLine
                  district={selectedMarket.district}
                  district_status={selectedMarket.district_status ?? 'unresolved'}
                  source_district_label={selectedMarket.source_district_label}
                />
                <VerificationChip status={selectedMarket.verification_status ?? 'unverified'} />
              </div>
            ) : null}

            <SegmentedControl
              label="Forecast horizon"
              name="horizon"
              options={HORIZONS}
              value={horizon}
              onChange={setHorizon}
            />
          </Card>
        </div>

        <div className="flex flex-col gap-space-md lg:col-span-8">
          <DataState
            state={forecastQuery}
            icon="query_stats"
            skeleton={
              <div className="flex flex-col gap-space-md">
                <SkeletonCard lines={4} />
                <SkeletonCard lines={5} />
              </div>
            }
            empty={
              <Card aria-labelledby="empty-forecast-heading" className="flex flex-col gap-3">
                <h2
                  id="empty-forecast-heading"
                  className="font-headline-sm text-headline-sm font-extrabold"
                >
                  Choose a mandi to check forecast availability
                </h2>
                <EmptyState
                  icon="query_stats"
                  title="No mandi selected yet"
                  message={
                    selectedCommodity
                      ? `Choose a market on the left or pick a forecast-ready ${forecastCropName} mandi below to inspect recent ${selectedCommodity.name} prices and see whether a 1-, 3-, or 7-day forecast is available.`
                      : 'Choose a commodity and a market on the left to check forecast availability.'
                  }
                />
              </Card>
            }
          >
            {({ result }) => {
              const unitLabel = formatUnitLabel(result.unit);
              const isAvailable = result.status === 'available' && result.forecast !== null;
              const forecast = result.forecast;
              const selectedPoint =
                forecast?.points.find((p) => String(p.horizon_days) === horizon) ??
                forecast?.points[forecast.points.length - 1] ??
                null;
              const actualSeries = result.actuals?.series ?? [];
              const lastActual =
                actualSeries.length > 0 ? actualSeries[actualSeries.length - 1] : null;
              const seriesStart = result.actuals?.first_observed_date ?? null;
              const seriesEnd = result.actuals?.last_observed_date ?? null;
              const cutoffDate = forecast?.cutoff_date ?? seriesEnd ?? null;
              const isPastTarget = Boolean(
                selectedPoint?.target_date && selectedPoint.target_date < todayIso,
              );

              if (!isAvailable || !selectedPoint) {
                return (
                  <>
                    <Card
                      aria-labelledby="unavailable-heading"
                      className="flex flex-col gap-space-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2
                          id="unavailable-heading"
                          className="font-headline-sm text-headline-sm font-extrabold"
                        >
                          Forecast unavailable for {result.commodity.name} · {result.market.name}
                        </h2>
                        <Chip icon="block" tone="caution">
                          Unavailable
                        </Chip>
                      </div>
                      <p className="font-body-md text-body-md text-on-surface">
                        {explainUnavailable(result)}
                      </p>
                      {seriesEnd ? (
                        <p className="font-label-xs text-label-xs font-semibold text-on-surface-variant">
                          Recorded series span: {formatDate(seriesStart)} – {formatDate(seriesEnd)}{' '}
                          ({formatCount(result.actuals?.observed_days_count ?? 0)} observed days)
                        </p>
                      ) : null}
                      <p className="rounded-xl bg-surface-container-low p-space-sm font-label-sm text-label-sm text-on-surface-variant">
                        <strong className="font-bold text-on-surface">API detail:</strong>{' '}
                        {result.reason ?? 'Ineligible historical series.'}
                      </p>
                      <div className="flex flex-wrap gap-2 font-label-xs text-label-xs">
                        <Chip icon="calendar_month">
                          Observed days: {formatCount(result.eligibility.observed_days)} /{' '}
                          {formatCount(result.eligibility.min_observed_days_required)} req
                        </Chip>
                        <Chip icon="percent">
                          Coverage: {Math.round(result.eligibility.coverage_ratio * 100)}% (min{' '}
                          {Math.round(result.eligibility.min_coverage_ratio_required * 100)}%)
                        </Chip>
                        <Chip icon="date_range">
                          Longest gap: {formatCount(result.eligibility.max_gap_days)}d (max{' '}
                          {formatCount(result.eligibility.max_gap_days_allowed)}d)
                        </Chip>
                      </div>
                    </Card>

                    {actualSeries.length > 0 ? (
                      <Card aria-labelledby="curve-heading" className="flex flex-col gap-3">
                        <h2
                          id="curve-heading"
                          className="font-headline-sm text-headline-sm font-extrabold"
                        >
                          Recorded historical prices (no forecast)
                        </h2>
                        <ForecastChart
                          actualSeries={actualSeries}
                          forecastPoints={[]}
                          cutoffDate={cutoffDate}
                          selectedHorizon={horizon}
                          unitLabel={unitLabel}
                        />
                        <p className="font-label-xs text-label-xs text-on-surface-variant">
                          Only actual historical observations are plotted above. Because this series
                          did not meet eligibility checks, no predicted prices are drawn.
                        </p>
                      </Card>
                    ) : null}
                  </>
                );
              }

              return (
                <>
                  <Card aria-labelledby="projection-heading" className="flex flex-col gap-space-sm">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-col gap-0.5">
                        <h2
                          id="projection-heading"
                          className="font-headline-sm text-headline-sm font-extrabold"
                        >
                          Estimated {selectedPoint.horizon_days}-day modal price
                        </h2>
                        <p className="font-label-xs text-label-xs text-on-surface-variant">
                          {result.commodity.name} · {result.market.name}
                          {result.market.state_name ? ` (${result.market.state_name})` : ''} ·{' '}
                          {unitLabel}
                        </p>
                        {seriesStart && seriesEnd ? (
                          <p className="font-label-xs text-label-xs text-on-surface-variant">
                            {forecast.regime === 'recent'
                              ? 'Active recent continuous series: '
                              : 'Last continuous historical series: '}
                            {formatDate(seriesStart)} – {formatDate(seriesEnd)} (
                            {formatCount(result.actuals.observed_days_count)} observed days)
                            {forecast.separated_recent_observed_days
                              ? ` · Isolated recent updates (${forecast.separated_recent_observed_days}d through ${formatDate(forecast.dataset_last_observed_date)}) held separately`
                              : ''}
                          </p>
                        ) : null}
                      </div>
                      <Chip icon="event">Cutoff {formatDate(forecast.cutoff_date)}</Chip>
                    </div>

                    <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-3">
                      <div className="flex flex-col gap-1 rounded-xl bg-tertiary-fixed/40 p-space-sm">
                        <span className="font-label-xs text-label-xs font-bold uppercase tracking-wide text-on-tertiary-fixed-variant">
                          {isPastTarget
                            ? `Historical-cutoff estimate (+${selectedPoint.horizon_days}d · ${formatDate(selectedPoint.target_date)})`
                            : `Predicted (+${selectedPoint.horizon_days}d · ${formatDate(selectedPoint.target_date)})`}
                        </span>
                        <span className="font-headline-md text-headline-md font-extrabold text-on-surface">
                          {formatWholeRupees(selectedPoint.point_price)}
                        </span>
                        <span className="font-label-xs text-label-xs text-on-surface-variant">
                          {isPastTarget
                            ? 'Past target date from historical cutoff — not a future or live prediction'
                            : 'Estimate only (not guaranteed)'}
                        </span>
                      </div>

                      <div className="flex flex-col gap-1 rounded-xl bg-surface-container-low p-space-sm">
                        <span className="font-label-xs text-label-xs font-bold uppercase tracking-wide text-on-surface-variant">
                          80% uncertainty range
                        </span>
                        <span className="font-headline-sm text-headline-sm font-extrabold text-on-surface">
                          {formatWholeRupees(selectedPoint.lower_price)} –{' '}
                          {formatWholeRupees(selectedPoint.upper_price)}
                        </span>
                        <span className="font-label-xs text-label-xs text-on-surface-variant">
                          ±{formatWholeRupees(selectedPoint.interval_half_width)} historical error
                          band
                        </span>
                      </div>

                      <div className="flex flex-col gap-1 rounded-xl bg-surface-container-low p-space-sm">
                        <span className="font-label-xs text-label-xs font-bold uppercase tracking-wide text-on-surface-variant">
                          Last observed ({formatDate(forecast.cutoff_date)})
                        </span>
                        <span className="font-headline-sm text-headline-sm font-extrabold text-primary">
                          {lastActual ? formatRupees(lastActual.modal_price) : '—'}
                        </span>
                        <span className="font-label-xs text-label-xs text-on-surface-variant">
                          Historical daily median ({formatCount(lastActual?.raw_row_count ?? 1)}{' '}
                          {(lastActual?.raw_row_count ?? 1) === 1 ? 'quote' : 'quotes'})
                        </span>
                        {lastActual?.high_intraday_dispersion ? (
                          <Chip icon="warning" tone="caution">
                            Multiple lots (&gt;20% spread
                            {lastActual.min_price !== null &&
                            lastActual.min_price !== undefined &&
                            lastActual.max_price !== null &&
                            lastActual.max_price !== undefined
                              ? `: ${formatRupees(lastActual.min_price)}–${formatRupees(lastActual.max_price)}`
                              : ''}
                            )
                          </Chip>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 pt-1 font-label-xs text-label-xs">
                      {forecast.points.map((pt) => {
                        const active = String(pt.horizon_days) === horizon;
                        const pastPoint = pt.target_date < todayIso;
                        return (
                          <button
                            key={pt.horizon_days}
                            type="button"
                            onClick={() => setHorizon(String(pt.horizon_days))}
                            className={`rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                              active
                                ? 'bg-primary-container font-bold text-on-primary'
                                : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container-high'
                            }`}
                          >
                            +{pt.horizon_days}d ({formatDate(pt.target_date)}
                            {pastPoint ? ' · past cutoff' : ''}):{' '}
                            {formatWholeRupees(pt.point_price)}
                          </button>
                        );
                      })}
                    </div>

                    <p className="font-label-xs text-label-xs text-on-surface-variant">
                      <strong className="font-semibold text-on-surface">Method selected:</strong>{' '}
                      {describeBaseline(selectedPoint.selected_model)} ({forecast.model_version}).
                    </p>
                  </Card>

                  <Card aria-labelledby="curve-heading" className="flex flex-col gap-3">
                    <h2
                      id="curve-heading"
                      className="font-headline-sm text-headline-sm font-extrabold"
                    >
                      Price trajectory curve (actuals vs estimate)
                    </h2>
                    <ForecastChart
                      actualSeries={actualSeries}
                      forecastPoints={forecast.points}
                      cutoffDate={forecast.cutoff_date}
                      selectedHorizon={horizon}
                      unitLabel={unitLabel}
                    />
                    <p className="font-label-xs text-label-xs text-on-surface-variant">
                      Solid green shows observed daily median prices up to{' '}
                      {formatDate(forecast.cutoff_date)}; missing market days remain blank. Dashed
                      amber shows statistical estimates for +1, +3 and +7 days from that cutoff
                      inside an 80% error band derived strictly from past errors.
                    </p>
                  </Card>

                  <Card aria-labelledby="backtest-heading" className="flex flex-col gap-space-sm">
                    <h2
                      id="backtest-heading"
                      className="font-headline-sm text-headline-sm font-extrabold"
                    >
                      Measured historical accuracy (+{selectedPoint.horizon_days}-day checks)
                    </h2>
                    <p className="font-body-sm text-body-sm text-on-surface-variant">
                      Tested chronologically across{' '}
                      <strong className="text-on-surface">
                        {formatCount(selectedPoint.backtest.evaluated_count)} past dates
                      </strong>{' '}
                      without looking ahead or filling missing days:
                    </p>
                    <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-3">
                      <div className="rounded-xl bg-surface-container-low p-space-sm">
                        <div className="font-label-xs text-label-xs text-on-surface-variant">
                          Typical miss (MAE / WAPE)
                        </div>
                        <div className="font-label-lg text-label-lg font-extrabold text-on-surface">
                          {formatRupees(selectedPoint.backtest.mae)} (
                          {selectedPoint.backtest.wape_pct}%)
                        </div>
                      </div>
                      <div className="rounded-xl bg-surface-container-low p-space-sm">
                        <div className="font-label-xs text-label-xs text-on-surface-variant">
                          Larger-swing error (RMSE)
                        </div>
                        <div className="font-label-lg text-label-lg font-extrabold text-on-surface">
                          {formatRupees(selectedPoint.backtest.rmse)}
                        </div>
                      </div>
                      <div className="rounded-xl bg-surface-container-low p-space-sm">
                        <div className="font-label-xs text-label-xs text-on-surface-variant">
                          80% band hit rate
                        </div>
                        <div className="font-label-lg text-label-lg font-extrabold text-on-surface">
                          {selectedPoint.backtest.pi80_coverage_pct !== null
                            ? `${selectedPoint.backtest.pi80_coverage_pct}%`
                            : '—'}
                        </div>
                      </div>
                    </div>
                  </Card>

                  <Disclosure
                    title="Eligibility checks, data quality & disclosures"
                    icon="verified"
                  >
                    <div className="flex flex-col gap-2">
                      <p>
                        Clean observed days:{' '}
                        <strong>{formatCount(result.eligibility.observed_days)}</strong> (
                        {Math.round(result.eligibility.coverage_ratio * 100)}% span coverage, max
                        gap {formatCount(result.eligibility.max_gap_days)} days, screened{' '}
                        {formatCount(result.eligibility.screened_unit_anomaly_rows)} unit-scale
                        anomaly row(s)).
                      </p>
                      <ul className="list-disc pl-5">
                        {result.disclosures.map((note) => (
                          <li key={note}>{note}</li>
                        ))}
                      </ul>
                    </div>
                  </Disclosure>
                </>
              );
            }}
          </DataState>

          <Card aria-labelledby="eligible-markets-heading" className="flex flex-col gap-space-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2
                  id="eligible-markets-heading"
                  className="font-headline-sm text-headline-sm font-extrabold"
                >
                  Forecast-ready {forecastCropName} mandis
                </h2>
                <p className="font-label-xs text-label-xs text-on-surface-variant">
                  Mandis verified against chronological backtest &amp; continuity rules (≥365 clean
                  days, ≥60% coverage, ≤31-day gap). Tap any mandi to load its forecast.
                </p>
              </div>
              <Chip icon="verified">Backtest verified</Chip>
            </div>

            <div className="flex flex-col gap-space-xs">
              <SearchField
                label={`Search forecast-ready ${forecastCropName} mandis`}
                placeholder="Filter forecast-ready mandis by name…"
                value={discoverySearch}
                onChange={setDiscoverySearch}
              />
              {candidateStates.length > 0 ? (
                <div
                  role="group"
                  aria-label="Filter forecast-ready mandis by state"
                  className="flex flex-wrap gap-1.5"
                >
                  <button
                    type="button"
                    aria-pressed={discoveryStateId === ''}
                    onClick={() => setDiscoveryStateId('')}
                    className={`min-h-[36px] rounded-full px-3 font-label-xs text-label-xs font-bold ${
                      discoveryStateId === ''
                        ? 'bg-primary-container text-on-primary'
                        : 'bg-surface-container-high text-on-surface-variant'
                    }`}
                  >
                    All candidate states
                  </button>
                  {candidateStates.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      aria-pressed={discoveryStateId === st.id}
                      onClick={() => setDiscoveryStateId(st.id)}
                      className={`min-h-[36px] rounded-full px-3 font-label-xs text-label-xs font-bold ${
                        discoveryStateId === st.id
                          ? 'bg-primary-container text-on-primary'
                          : 'bg-surface-container-high text-on-surface-variant'
                      }`}
                    >
                      {st.name}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            {eligibleMarketsQuery.status === 'loading' ||
            (eligibleMarketsQuery.status === 'unavailable' && catalogue.status === 'loading') ? (
              <div
                role="status"
                aria-busy="true"
                aria-label={`Loading forecast-ready ${forecastCropName} mandis`}
              >
                <SkeletonCard lines={3} />
              </div>
            ) : eligibleMarketsQuery.status === 'error' ? (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-container-low p-space-sm font-label-xs text-label-xs text-on-surface-variant"
              >
                <span>
                  Could not load the verified {forecastCropName} mandi directory right now (
                  {eligibleMarketsQuery.reason}). You can still select any market manually above.
                </span>
                <button
                  type="button"
                  onClick={eligibleMarketsQuery.retry}
                  className="min-h-[36px] rounded-lg bg-surface-container-high px-3 font-bold text-on-surface"
                >
                  Retry list
                </button>
              </div>
            ) : eligibleMarketsQuery.items.length === 0 ? (
              <EmptyState
                icon="search_off"
                message={
                  selectedCommodity && !isForecastCommodity(selectedCommodity.name)
                    ? `Forecasts currently cover ${FORECAST_COMMODITY_LABEL} only.`
                    : `No ${forecastCropName} mandis in this filter meet the continuity criteria (≥365 clean days, ≥60% coverage, ≤31-day gap).`
                }
              >
                {discoveryStateId || discoverySearch ? (
                  <button
                    type="button"
                    onClick={() => {
                      setDiscoveryStateId('');
                      setDiscoverySearch('');
                    }}
                    className="min-h-[44px] rounded-xl bg-surface-container-high px-space-md font-label-md text-label-md font-bold text-on-surface"
                  >
                    Show all candidate states
                  </button>
                ) : null}
              </EmptyState>
            ) : (
              <div className="flex flex-col gap-space-xs">
                <ul className="grid grid-cols-1 gap-space-xs sm:grid-cols-2">
                  {eligibleMarketsQuery.items.map((item) => {
                    const mktState = item.market?.state;
                    const mktDistrict = item.market?.district;
                    const elig = item.eligibility;
                    const selected =
                      marketId === item.market.id && commodityId === item.commodity.id;
                    return (
                      <li key={item.market.id}>
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() => {
                            setFilterEdits({
                              commodityId: item.commodity.id || defaultCommodityId,
                              stateId: mktState?.id ?? '',
                              districtId: mktDistrict?.id ?? '',
                              marketId: item.market.id,
                              marketSearch: '',
                            });
                          }}
                          className={`flex min-h-[48px] w-full flex-col gap-1 rounded-xl p-space-sm text-left transition-colors ${
                            selected
                              ? 'bg-primary-container text-on-primary shadow-sm'
                              : 'bg-surface-container-low text-on-surface hover:bg-surface-container-high'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="font-label-md text-label-md font-bold">
                              {item.market.name}
                            </span>
                            <span
                              className={`font-label-xs text-label-xs font-semibold ${
                                selected ? 'text-on-primary-container' : 'text-on-surface-variant'
                              }`}
                            >
                              Cutoff {formatDate(elig?.cutoff_date)}
                            </span>
                          </div>
                          <span
                            className={`font-label-xs text-label-xs ${
                              selected ? 'text-on-primary-container' : 'text-on-surface-variant'
                            }`}
                          >
                            {mktState?.name ?? 'Unknown state'}
                            {mktDistrict?.name ? ` · ${mktDistrict.name}` : ''} ·{' '}
                            {formatCount(elig?.observed_days ?? 0)} clean days (
                            {Math.round((elig?.coverage_ratio ?? 0) * 100)}%)
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <LoadMore pager={eligibleMarketsQuery} noun="eligible mandis" align="start" />
              </div>
            )}
          </Card>

          <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2">
            <LinkButton to="/dashboard" icon="dashboard" variant="primary">
              Compare mandis &amp; history
            </LinkButton>
            <UnavailableAction
              icon="notifications_active"
              variant="tonal"
              reason="Price alerts are not available yet."
            >
              Set price alert
            </UnavailableAction>
          </div>
        </div>
      </div>
    </div>
  );
}
