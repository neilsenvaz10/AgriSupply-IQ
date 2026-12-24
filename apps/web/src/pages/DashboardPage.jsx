import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CoverageOverview } from '../components/market/CoverageOverview';
import { DataQualityPanel } from '../components/market/DataQualityPanel';
import {
  Chip,
  DistrictLine,
  FreshnessBadge,
  HistoricalBadge,
  LoadMore,
  MandiObservationCard,
  PriceSeriesChart,
  VerificationChip,
  WindowControls,
} from '../components/market/historical';
import { MaterialIcon } from '../components/ui/MaterialIcon';
import { RegistrySelect, SearchField } from '../components/ui/controls';
import { DataState } from '../components/ui/DataState';
import {
  Card,
  EmptyState,
  InfoBanner,
  LinkButton,
  SkeletonCard,
} from '../components/ui/primitives';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import {
  useCommodityCatalogue,
  useCoverage,
  useDistricts,
  useMandiObservations,
  useMandiSummary,
  useMarketDetail,
  useMarketDirectory,
  useOptionalProfile,
  useStates,
} from '../services/agri';
import { addDays, formatCount, formatDate, formatRupees } from '../services/agri/format';
import { MAX_RANGE_DAYS, spanDays } from '../services/agri/historical';
import { useAuth } from '../services/auth/context';

const DEFAULT_WINDOW_DAYS = 90;
const OBSERVATION_LIMIT = 25;

/** Delays server-side mandi directory search until typing pauses. */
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

const DISTRICT_STATUS_OPTIONS = [
  { value: 'resolved', label: 'District resolved' },
  { value: 'unresolved', label: 'District unresolved' },
];

/** Checks that two mandi summaries can be compared numerically without mixing currencies, units, or unit bases. */
function hasCompatibleUnits(a, b) {
  if (!a || !b || a.mixed_units || b.mixed_units) return false;
  if (!a.price_unit || !b.price_unit) return true;
  return (
    a.price_currency === b.price_currency &&
    a.price_unit === b.price_unit &&
    a.unit_basis === b.unit_basis
  );
}

/** Formats a summary unit basis clearly without inventing independent confirmation. */
function describeUnitProvenance(summary) {
  if (summary.mixed_units) return 'Mixed units / bases — not aggregated';
  if (!summary.price_unit) return 'No priced observations in window';
  const currency = summary.price_currency ?? 'INR';
  const basis =
    summary.unit_basis === 'assumed_from_documentation'
      ? 'assumed from documentation, not independently confirmed'
      : (summary.unit_basis ?? 'source stated');
  return `${currency}/${summary.price_unit} (${basis})`;
}

/**
 * Historical Market Intelligence Dashboard (Milestone 10.1–13.6).
 * Reads only verified historical mandi observations and summary endpoints (is_live: false).
 */
export function DashboardPage() {
  useDocumentTitle('Dashboard');

  const auth = useAuth();
  const profileQuery = useOptionalProfile();
  const profile = profileQuery.status === 'ready' ? profileQuery.profile : null;

  const [dismissProfileDefaults, setDismissProfileDefaults] = useState(false);
  const [filterEdits, setFilterEdits] = useState(
    /** @type {{ commodityId?: string, stateId?: string, districtId?: string, districtStatus?: string, marketSearch?: string, marketId?: string, compareMarketId?: string }} */ ({}),
  );
  const [windowEdit, setWindowEdit] = useState(
    /** @type {{ from: string, to: string } | null} */ (null),
  );

  const coverage = useCoverage();
  const states = useStates();
  const catalogue = useCommodityCatalogue();

  const mandiCommodities = useMemo(
    () =>
      catalogue.status === 'ready'
        ? catalogue.data.items.filter((c) => c.coverage.mandi_daily.observations > 0)
        : [],
    [catalogue],
  );
  const stateOnlyCommodities = useMemo(
    () =>
      catalogue.status === 'ready'
        ? catalogue.data.items.filter(
            (c) =>
              c.coverage.mandi_daily.observations === 0 && c.coverage.state_daily.observations > 0,
          )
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

  const savedNonMandiCrops = useMemo(() => {
    if (!profile || !profile.commodities?.length || profileMandiCommodity) return [];
    return profile.commodities.map((c) => c.name);
  }, [profile, profileMandiCommodity]);

  const useDefaults = Boolean(profile && !dismissProfileDefaults);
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
    : useDefaults && !hasOwn(filterEdits, 'stateId') && !hasOwn(filterEdits, 'districtId')
      ? (profile?.market?.id ?? '')
      : '';
  const districtStatus = filterEdits.districtStatus ?? '';
  const marketSearch = filterEdits.marketSearch ?? '';
  const searchQuery = useDebounced(marketSearch.trim());
  const compareMarketId = filterEdits.compareMarketId ?? '';
  const defaultMandiCommodity = useMemo(
    () =>
      mandiCommodities.find((c) => c.name.trim().toLowerCase() === 'potato') ??
      mandiCommodities[0] ??
      null,
    [mandiCommodities],
  );
  const selectedCommodityId = hasOwn(filterEdits, 'commodityId')
    ? (filterEdits.commodityId ?? '')
    : useDefaults
      ? (profileMandiCommodity?.id ?? '')
      : '';
  const commodityId = selectedCommodityId || defaultMandiCommodity?.id || '';
  const commodity = mandiCommodities.find((c) => c.id === commodityId) ?? null;

  const districts = useDistricts(stateId);
  const directory = useMarketDirectory({
    stateId,
    districtId,
    districtStatus,
    q: searchQuery,
  });
  const inDirectory = directory.items.some((m) => m.id === marketId);
  const marketDetailQuery = useMarketDetail(
    marketId && directory.status === 'ready' && !inDirectory ? marketId : '',
  );

  const cov = coverage.status === 'ready' ? coverage.data.coverage : null;
  const hasVerifiedApiUpdates = Boolean(cov?.freshness?.has_verified_api_updates);
  const datasetLast = cov?.granularities.mandi_daily.last_date ?? null;
  const commodityLast = commodity?.coverage.mandi_daily.last_date ?? null;
  const windowEnd = commodityLast ?? datasetLast;

  const defaultWindow = windowEnd
    ? { from: addDays(windowEnd, -(DEFAULT_WINDOW_DAYS - 1)), to: windowEnd }
    : null;
  const win = windowEdit ?? defaultWindow;
  const windowValid = Boolean(
    win && win.from && win.to && win.from <= win.to && spanDays(win.from, win.to) <= MAX_RANGE_DAYS,
  );

  const summaryQuery = useMandiSummary(
    {
      commodityId,
      stateId,
      districtId,
      marketId,
      districtStatus,
      from: win?.from ?? '',
      to: win?.to ?? '',
    },
    {
      enabled: Boolean(commodityId && windowValid),
      unavailableReason:
        !windowValid && win
          ? `Select a valid date window (from <= to, at most ${MAX_RANGE_DAYS} days).`
          : 'Waiting for commodity coverage metadata.',
    },
  );
  const summaryHasApiUpdates = Boolean(
    summaryQuery.data?.meta?.freshness?.has_verified_api_updates,
  );

  const observations = useMandiObservations(
    {
      commodityId,
      stateId,
      districtId,
      marketId,
      districtStatus,
      from: win?.from ?? '',
      to: win?.to ?? '',
    },
    {
      enabled: Boolean(commodityId && windowValid),
      unavailableReason:
        !windowValid && win
          ? `Select a valid date window (from <= to, at most ${MAX_RANGE_DAYS} days).`
          : 'Waiting for commodity coverage metadata.',
      pageSize: OBSERVATION_LIMIT,
    },
  );

  const commodityOptions = mandiCommodities.map((c) => ({
    value: c.id,
    label: `${c.name} (${formatCount(c.coverage.mandi_daily.observations)} rows)`,
  }));
  const stateOptions =
    states.status === 'ready' ? states.data.items.map((s) => ({ value: s.id, label: s.name })) : [];
  const districtOptions =
    districts.status === 'ready'
      ? districts.data.items.map((d) => ({ value: d.id, label: d.name }))
      : [];

  const profileMarketFallback =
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

  const selectedMarket =
    directory.items.find((m) => m.id === marketId) ??
    (marketDetailQuery.status === 'ready' ? marketDetailQuery.data : null) ??
    profileMarketFallback;

  const marketOptions = useMemo(() => {
    const options = directory.items.map((m) => ({
      value: m.id,
      label:
        m.district_status === 'unresolved'
          ? `${m.name} (${m.state.name} · district unresolved)`
          : `${m.name} (${m.district?.name ?? m.state.name})`,
    }));
    if (marketId && selectedMarket && !options.some((o) => o.value === marketId)) {
      options.unshift({
        value: selectedMarket.id,
        label:
          selectedMarket.district?.name || selectedMarket.state?.name
            ? `${selectedMarket.name} (${selectedMarket.district?.name ?? selectedMarket.state?.name})`
            : selectedMarket.name,
      });
    }
    return options;
  }, [directory.items, marketId, selectedMarket]);

  const selectedStateName = stateOptions.find((o) => o.value === stateId)?.label ?? null;
  const selectedDistrictName =
    districtOptions.find((o) => o.value === districtId)?.label ??
    (profile?.district?.id === districtId ? profile.district.name : null);
  const districtScopeLabel =
    districtStatus === 'resolved'
      ? 'District resolved only'
      : districtStatus === 'unresolved'
        ? 'District unresolved only'
        : 'All district statuses';
  const activeCompareMarketId =
    compareMarketId && compareMarketId !== marketId ? compareMarketId : '';
  const compareMarket = directory.items.find((m) => m.id === activeCompareMarketId) ?? null;
  const compareMarketOptions = marketOptions.filter((o) => o.value !== marketId);
  const compareSummaryQuery = useMandiSummary(
    {
      commodityId,
      stateId,
      districtId,
      marketId: activeCompareMarketId,
      districtStatus,
      from: win?.from ?? '',
      to: win?.to ?? '',
    },
    {
      enabled: Boolean(activeCompareMarketId && commodityId && windowValid),
      unavailableReason: !windowValid
        ? `Select a valid date window (from <= to, at most ${MAX_RANGE_DAYS} days).`
        : 'Select a second mandi above to compare historical gross prices.',
    },
  );
  const windowCalendarDays = win && windowValid ? spanDays(win.from, win.to) : 0;

  const latestDayShortcut =
    !stateId && !districtId && !marketId && !districtStatus && commodityLast ? commodityLast : null;
  const hasSavedPrefs = Boolean(
    profile && (profile.state || profile.district || profile.market || profile.commodities?.length),
  );
  const usingCustomEdits = Object.keys(filterEdits).length > 0 || dismissProfileDefaults;
  const hasActiveFilters = Boolean(
    filterEdits.commodityId ||
    stateId ||
    districtId ||
    districtStatus ||
    marketSearch ||
    marketId ||
    compareMarketId ||
    windowEdit,
  );
  const resetAllFilters = () => {
    setDismissProfileDefaults(true);
    setFilterEdits({});
    setWindowEdit(null);
  };

  const noMandiCommodities = catalogue.status === 'ready' && mandiCommodities.length === 0;
  const kpiStatus =
    catalogue.status === 'error'
      ? 'error'
      : catalogue.status === 'loading'
        ? 'loading'
        : noMandiCommodities
          ? 'ready'
          : summaryQuery.status;
  const kpiReason = catalogue.status === 'error' ? catalogue.reason : summaryQuery.reason;
  const kpiRetry = catalogue.status === 'error' ? catalogue.retry : summaryQuery.retry;

  return (
    <div className="flex flex-col gap-space-lg">
      <div className="flex flex-col gap-space-xs">
        <div className="flex flex-wrap items-start justify-between gap-space-sm">
          <h1
            id="page-title"
            className="font-headline-lg-mobile text-headline-lg-mobile font-extrabold tracking-tight text-primary md:font-headline-display md:text-headline-lg"
          >
            Welcome to FASALYTICS
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="#quick-compare-heading"
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-full bg-primary-container px-space-md font-label-md text-label-md font-bold text-on-primary shadow-sm"
            >
              <MaterialIcon name="compare_arrows" className="text-[20px]" />
              Compare 2 mandis below
            </a>
            <LinkButton to="/compare" icon="route" variant="secondary">
              Open mandi comparison
            </LinkButton>
          </div>
        </div>
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          {hasVerifiedApiUpdates
            ? 'Check daily crop prices across Indian mandis from historical archive files and official data.gov.in daily batches — delayed daily reports over unverified markets, not live exchange rates, forecasts, or trading recommendations.'
            : 'Check past daily crop prices across Indian mandis. Historical archive data only — not today’s live market rates, forecasts, or trading recommendations.'}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-space-xs">
          <HistoricalBadge>
            {`Historical snapshot · is_live: ${String(summaryQuery.data?.meta?.is_live ?? false)}`}
          </HistoricalBadge>
          {hasVerifiedApiUpdates ? <FreshnessBadge freshness={cov.freshness} /> : null}
        </div>
      </div>

      <InfoBanner icon="history">
        Mandi-level daily prices cover {mandiCommodities.length || 5} crops (Potato, Onion, Wheat,
        Tomato, Rice) in INR/quintal (100 kg; assumed from source documentation).{' '}
        {stateOnlyCommodities.length > 0
          ? `${formatCount(stateOnlyCommodities.length)} additional crops`
          : 'Other crops'}{' '}
        have state-level daily prices with varying units — kept separate on Explore Markets and
        Commodities.
      </InfoBanner>

      <Card aria-labelledby="filters-heading" className="flex flex-col gap-space-md">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id="filters-heading" className="font-headline-sm text-headline-sm font-extrabold">
              Market and date filters
            </h2>
            <p className="font-label-xs text-label-xs text-on-surface-variant">
              1. Pick a crop · 2. Narrow by state, district, or search a mandi · 3. Adjust dates (up
              to 366 days).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={resetAllFilters}
                className="min-h-[44px] rounded-full bg-surface-container-high px-space-md font-label-md text-label-md font-bold text-on-surface"
              >
                Reset filters
              </button>
            ) : null}
            <LinkButton to="/markets" icon="storefront" variant="secondary">
              Explore markets &amp; state prices
            </LinkButton>
            <LinkButton to="/commodities" icon="eco" variant="secondary">
              Commodity coverage
            </LinkButton>
          </div>
        </div>

        {auth.status === 'signed-in' ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-container-low p-space-sm font-label-xs text-label-xs text-on-surface-variant">
            {profileQuery.status === 'loading' ? (
              <span>Checking your saved farmer preferences…</span>
            ) : profileQuery.status === 'error' ? (
              <span>
                Saved preferences could not be loaded right now; showing public all-India filters.
              </span>
            ) : hasSavedPrefs ? (
              <>
                <div className="flex flex-col gap-0.5">
                  <span className="font-bold text-on-surface">
                    {useDefaults && !usingCustomEdits
                      ? 'Saved farmer preferences applied'
                      : 'Saved farmer preferences available'}
                    {profile?.state || profile?.district || profile?.market
                      ? ` · ${[profile?.state?.name, profile?.district?.name, profile?.market?.name]
                          .filter(Boolean)
                          .join(' · ')}`
                      : ''}
                  </span>
                  {savedNonMandiCrops.length > 0 ? (
                    <span>
                      Your saved crop(s) ({savedNonMandiCrops.join(', ')}) have state-level daily
                      records only on Explore Markets; Dashboard shows mandi-level{' '}
                      {commodity?.name ?? 'crops'}.
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {usingCustomEdits ? (
                    <button
                      type="button"
                      onClick={() => {
                        setDismissProfileDefaults(false);
                        setFilterEdits({});
                        setWindowEdit(null);
                      }}
                      className="min-h-[36px] rounded-lg bg-primary-fixed px-3 font-bold text-on-primary-fixed"
                    >
                      Use saved defaults
                    </button>
                  ) : null}
                  <Link to="/profile" className="font-bold text-primary underline">
                    Edit in Profile
                  </Link>
                </div>
              </>
            ) : (
              <span>
                Save your home State, District, Mandi, and Crops in{' '}
                <Link to="/profile" className="font-bold text-primary underline">
                  Profile
                </Link>{' '}
                to set default filters here.
              </span>
            )}
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2 lg:grid-cols-5">
          <RegistrySelect
            label="Commodity"
            placeholder={
              catalogue.status === 'ready' ? 'Select mandi commodity' : 'Loading commodities…'
            }
            unavailable={catalogue.status !== 'ready'}
            options={commodityOptions}
            value={commodityId}
            onChange={(value) => {
              setFilterEdits((prev) => ({ ...prev, commodityId: value }));
              setWindowEdit(null);
            }}
          />
          <RegistrySelect
            label="State"
            placeholder="All states"
            unavailable={states.status !== 'ready'}
            options={stateOptions}
            value={stateId}
            onChange={(value) => {
              setFilterEdits((prev) => ({
                ...prev,
                stateId: value,
                districtId: '',
                marketId: '',
                compareMarketId: '',
              }));
            }}
          />
          <RegistrySelect
            label="District"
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
            onChange={(value) => {
              setFilterEdits((prev) => ({
                ...prev,
                districtId: value,
                marketId: '',
                compareMarketId: '',
              }));
            }}
          />
          <RegistrySelect
            label="Mandi"
            placeholder={
              directory.status === 'ready'
                ? marketOptions.length === 0
                  ? 'No matching mandis'
                  : districtId
                    ? 'All mandis in selected district'
                    : stateId
                      ? 'All mandis in selected state'
                      : 'All mandis'
                : directory.status === 'error'
                  ? 'Markets could not be loaded'
                  : 'Loading markets…'
            }
            unavailable={directory.status !== 'ready' || marketOptions.length === 0}
            options={marketOptions}
            value={marketId}
            onChange={(value) => setFilterEdits((prev) => ({ ...prev, marketId: value }))}
          />
          <RegistrySelect
            label="District status"
            placeholder="All mandis (resolved & unresolved)"
            unavailable={false}
            options={DISTRICT_STATUS_OPTIONS}
            value={districtStatus}
            onChange={(value) => {
              setFilterEdits((prev) => ({
                ...prev,
                districtStatus: value,
                marketId: '',
                compareMarketId: '',
              }));
            }}
          />
        </div>

        <SearchField
          label="Search mandis"
          placeholder="Search mandi by name (e.g. Azadpur, Lasalgaon)…"
          value={marketSearch}
          onChange={(value) => {
            setFilterEdits((prev) => ({
              ...prev,
              marketSearch: value,
              marketId: '',
              compareMarketId: '',
            }));
          }}
          hint="Searches matching mandis across India or within your chosen state and district (loads 50 at a time)."
        />

        {directory.status === 'error' ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-error-container p-space-sm font-label-xs text-label-xs text-on-error-container"
          >
            <span>Could not load market directory: {directory.reason}</span>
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
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-container-low p-space-sm font-label-xs text-label-xs text-on-surface-variant">
            <span className="font-bold text-on-surface">{selectedMarket.name}</span>
            {selectedMarket.state?.name ? <span>· {selectedMarket.state.name} ·</span> : null}
            <DistrictLine
              district={selectedMarket.district}
              district_status={selectedMarket.district_status ?? 'unresolved'}
              source_district_label={selectedMarket.source_district_label}
            />
            <VerificationChip status={selectedMarket.verification_status ?? 'unverified'} />
            {selectedMarket.district_status === 'unresolved' ? (
              <Chip icon="location_off" tone="caution">
                District unresolved
              </Chip>
            ) : null}
          </div>
        ) : null}

        {win ? (
          <WindowControls
            from={win.from}
            to={win.to}
            onChange={setWindowEdit}
            minDate={
              commodity?.coverage.mandi_daily.first_date ??
              cov?.granularities.mandi_daily.first_date
            }
            maxDate={
              commodity?.coverage.mandi_daily.last_date ?? cov?.granularities.mandi_daily.last_date
            }
            latestDay={latestDayShortcut}
            onReset={() => setWindowEdit(null)}
          />
        ) : null}
      </Card>

      <section aria-labelledby="kpi-heading" className="flex flex-col gap-space-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h2 id="kpi-heading" className="font-headline-sm text-headline-sm font-extrabold">
              Historical summary ({commodity?.name ?? 'Select a commodity'})
            </h2>
            <p className="font-label-xs text-label-xs text-on-surface-variant">
              Scope: {commodity?.name ?? 'No commodity'} · {selectedStateName ?? 'All states'} ·{' '}
              {selectedDistrictName ?? 'All districts'} · {districtScopeLabel} ·{' '}
              {selectedMarket?.name ?? 'All mandis'}
            </p>
            {!marketId ? (
              <p className="font-label-xs text-label-xs text-on-surface-variant">
                Showing an average across all matching mandis and varieties — select a State,
                District, and Mandi above to inspect local rates.
              </p>
            ) : null}
          </div>
          {win ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-surface-container-high px-3 py-1 font-label-xs text-label-xs font-bold text-on-surface">
              Date range: {formatDate(win.from)} – {formatDate(win.to)} (
              {formatCount(windowCalendarDays)} days)
            </span>
          ) : null}
        </div>

        <DataState
          state={{
            status: kpiStatus,
            data: noMandiCommodities ? { summary: null, series: [] } : summaryQuery.data,
            reason: kpiReason,
            needs: '',
            retry: kpiRetry,
          }}
          icon="analytics"
          skeleton={
            <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2 lg:grid-cols-4">
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
            </div>
          }
        >
          {({ summary }) =>
            !summary ? (
              <EmptyState
                icon="inventory_2"
                message="No commodity with mandi-level observations is available in the historical archive."
              />
            ) : (
              <div className="flex flex-col gap-space-sm">
                {summary.mixed_units ? (
                  <InfoBanner icon="warning">
                    Matching rows span multiple units or unit bases, so numeric price averages and
                    ranges are omitted rather than silently mixed.
                  </InfoBanner>
                ) : null}
                <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2 lg:grid-cols-4">
                  <Card as="article" className="flex flex-col gap-1.5">
                    <p className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                      Observations &amp; reporting mandis
                    </p>
                    <p className="font-metric-lg text-metric-lg font-extrabold text-on-surface">
                      {formatCount(summary.observation_count)}
                    </p>
                    <p className="font-label-xs text-label-xs font-semibold text-on-surface">
                      Across {formatCount(summary.market_count)}{' '}
                      {summary.market_count === 1 ? 'reporting mandi' : 'reporting mandis'}
                    </p>
                    <p className="font-label-xs text-label-xs text-on-surface-variant">
                      Total historical daily price rows recorded across all matching varieties and
                      grades in this date range.
                    </p>
                  </Card>

                  <Card as="article" className="flex flex-col gap-1.5">
                    <p className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                      {summary.representative_modal_price !== undefined
                        ? 'Representative modal price (median)'
                        : 'Average modal price'}
                    </p>
                    <p className="font-metric-lg text-metric-lg font-extrabold text-primary">
                      {summary.mixed_units
                        ? 'Mixed units'
                        : formatRupees(
                            summary.representative_modal_price !== undefined
                              ? summary.representative_modal_price
                              : summary.avg_modal_price,
                          )}
                    </p>
                    <p className="font-label-xs text-label-xs font-semibold text-on-surface">
                      {describeUnitProvenance(summary)}
                    </p>
                    <p className="font-label-xs text-label-xs text-on-surface-variant">
                      {summary.representative_modal_price !== undefined
                        ? `Causal anomaly-screened daily median across ${formatCount(summary.quote_count ?? summary.observation_count)} valid quote(s) (1 quintal = 100 kg) — never weighted by fabricated volume.`
                        : 'Simple average of each record’s most commonly traded (modal) price (1 quintal = 100 kg) — not weighted by arrival volume.'}
                    </p>
                    {summary.high_intraday_dispersion ? (
                      <Chip icon="warning" tone="caution">
                        Multiple lots (&gt;20% spread) on{' '}
                        {formatCount(summary.high_dispersion_days ?? 1)} day(s)
                        {summary.max_intraday_spread_pct
                          ? ` · up to ${summary.max_intraday_spread_pct}%`
                          : ''}
                      </Chip>
                    ) : null}
                    {(summary.screened_outlier_count ?? 0) > 0 ? (
                      <p className="font-label-xs text-label-xs text-on-surface-variant">
                        Excluded {formatCount(summary.screened_outlier_count)} anomalous quote(s)
                        causally before computing daily medians.
                      </p>
                    ) : null}
                  </Card>

                  <Card as="article" className="flex flex-col gap-1.5">
                    <p className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                      Observed min – max
                    </p>
                    <p className="font-metric-md text-metric-md font-extrabold text-on-surface">
                      {summary.mixed_units || summary.observation_count === 0
                        ? '—'
                        : `${formatRupees(summary.min_price)} – ${formatRupees(summary.max_price)}`}
                    </p>
                    <p className="font-label-xs text-label-xs font-semibold text-on-surface">
                      {summary.price_unit
                        ? `${summary.price_currency ?? 'INR'}/${summary.price_unit} (assumed)`
                        : 'No observations in range'}
                    </p>
                    <p className="font-label-xs text-label-xs text-on-surface-variant">
                      Lowest minimum and highest maximum price reported in the archive window,
                      including extreme lots.
                    </p>
                  </Card>

                  <Card as="article" className="flex flex-col gap-1.5">
                    <p className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                      Latest observed date
                    </p>
                    <p className="font-metric-md text-metric-md font-extrabold text-on-surface">
                      {formatDate(summary.last_observed_date)}
                    </p>
                    <p className="font-label-xs text-label-xs font-semibold text-on-surface">
                      {summaryHasApiUpdates
                        ? 'Historical + OGD daily batch date (not live)'
                        : 'Historical archive date (not live)'}
                    </p>
                    <p className="font-label-xs text-label-xs text-on-surface-variant">
                      {summary.first_observed_date
                        ? `First in range: ${formatDate(summary.first_observed_date)} · `
                        : ''}
                      Sources:{' '}
                      {summary.sources.length > 0
                        ? summary.sources.map((s) => s.code).join(', ')
                        : 'none'}
                    </p>
                  </Card>
                </div>
              </div>
            )
          }
        </DataState>
      </section>

      <Card aria-labelledby="trend-heading" className="flex flex-col gap-space-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="trend-heading" className="font-headline-sm text-headline-sm font-extrabold">
            Daily modal price trend
          </h2>
          <HistoricalBadge>Missing days omitted · not interpolated</HistoricalBadge>
        </div>

        <DataState
          state={{
            status: kpiStatus,
            data: noMandiCommodities ? { summary: null, series: [] } : summaryQuery.data,
            reason: kpiReason,
            needs: '',
            retry: kpiRetry,
          }}
          icon="show_chart"
          skeleton={<SkeletonCard lines={4} />}
        >
          {({ summary, series }) => {
            if (!summary) {
              return (
                <EmptyState
                  icon="show_chart"
                  message="No commodity with mandi-level observations is available to chart."
                />
              );
            }
            if (summary.mixed_units) {
              return (
                <EmptyState
                  icon="warning"
                  message="Trend chart hidden because matching records span multiple units or unit bases."
                />
              );
            }
            const points = series
              .map((p) => {
                const rep =
                  p.representative_modal_price !== undefined
                    ? p.representative_modal_price
                    : p.avg_modal_price;
                return rep !== null
                  ? { id: p.observed_date, date: p.observed_date, value: rep }
                  : null;
              })
              .filter(Boolean);
            if (points.length === 0) {
              return (
                <EmptyState
                  icon="event_busy"
                  message={`No mandi observations exist for these filters between ${formatDate(win?.from)} and ${formatDate(win?.to)}. Missing dates mean no record was available — never that the price was ₹0.`}
                />
              );
            }
            return (
              <div className="flex flex-col gap-2">
                <PriceSeriesChart
                  points={points}
                  unitLabel={`${describeUnitProvenance(summary)} · ${formatCount(points.length)} observed day(s)`}
                />
                <p className="font-label-xs text-label-xs text-on-surface-variant">
                  Observed on {formatCount(points.length)} of {formatCount(windowCalendarDays)}{' '}
                  calendar days in this historical window. Blank gaps mean no price record is
                  available for those dates — never that the price was ₹0.
                </p>
              </div>
            );
          }}
        </DataState>
      </Card>

      <Card aria-labelledby="quick-compare-heading" className="flex flex-col gap-space-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2
              id="quick-compare-heading"
              className="scroll-mt-24 font-headline-sm text-headline-sm font-extrabold"
            >
              Side-by-side historical mandi check
            </h2>
            <p className="font-label-xs text-label-xs text-on-surface-variant">
              Read-only gross archive prices for {commodity?.name ?? 'the selected commodity'} over{' '}
              {win ? `${formatDate(win.from)} – ${formatDate(win.to)}` : 'the active date range'}.
              Transport, mandi fees, and spoilage costs are not included.
            </p>
          </div>
          <HistoricalBadge>Same commodity &amp; unit · not net realization</HistoricalBadge>
        </div>

        <RegistrySelect
          label="Compare with mandi"
          placeholder={
            compareMarketOptions.length > 0
              ? 'Select a mandi to compare side-by-side'
              : 'Load or search mandis above to compare'
          }
          unavailable={
            directory.status !== 'ready' || compareMarketOptions.length === 0 || !commodityId
          }
          options={compareMarketOptions}
          value={activeCompareMarketId}
          onChange={(value) => setFilterEdits((prev) => ({ ...prev, compareMarketId: value }))}
        />

        {selectedStateName ? (
          <p className="font-label-xs text-label-xs text-on-surface-variant">
            Showing mandis in {selectedStateName}
            {selectedDistrictName ? ` (${selectedDistrictName})` : ''}. Clear the State or District
            filter above if you want to compare across a wider area.
          </p>
        ) : null}

        {!activeCompareMarketId ? (
          <p className="font-label-xs text-label-xs text-on-surface-variant">
            {!marketId
              ? 'Tip: Pick a primary Mandi in Market and date filters above first, then pick a second mandi here for a 1-to-1 comparison. '
              : ''}
            Choose a second mandi from the loaded list to compare historical modal average, min–max
            range, and observation count side-by-side. Transport and spoilage cost estimates remain
            in <code>Compare Mandis</code>.
          </p>
        ) : (
          <DataState
            state={{
              status:
                summaryQuery.status === 'ready' && compareSummaryQuery.status === 'ready'
                  ? 'ready'
                  : summaryQuery.status === 'error'
                    ? 'error'
                    : compareSummaryQuery.status,
              data:
                summaryQuery.data && compareSummaryQuery.data
                  ? {
                      primary: summaryQuery.data.summary,
                      secondary: compareSummaryQuery.data.summary,
                    }
                  : null,
              reason:
                summaryQuery.status === 'error' ? summaryQuery.reason : compareSummaryQuery.reason,
              needs: '',
              retry: () => {
                summaryQuery.retry?.();
                compareSummaryQuery.retry?.();
              },
            }}
            icon="compare_arrows"
            skeleton={<SkeletonCard lines={3} />}
          >
            {({ primary, secondary }) => {
              const compatible = hasCompatibleUnits(primary, secondary);
              return (
                <div className="flex flex-col gap-space-sm">
                  {!compatible ? (
                    <InfoBanner icon="warning">
                      Cannot compare numeric prices because units or unit bases differ or are mixed
                      ({describeUnitProvenance(primary)} vs {describeUnitProvenance(secondary)}).
                    </InfoBanner>
                  ) : null}
                  <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2">
                    {[
                      {
                        label: selectedMarket
                          ? `Selection: ${selectedMarket.name}`
                          : `Scope: ${selectedStateName ?? 'All states'} (${districtScopeLabel})`,
                        market: selectedMarket,
                        stats: primary,
                      },
                      {
                        label: `Compared mandi: ${compareMarket?.name ?? 'Selected mandi'}`,
                        market: compareMarket,
                        stats: secondary,
                      },
                    ].map(({ label, market: mkt, stats }) => (
                      <article
                        key={label}
                        className="flex flex-col gap-1.5 rounded-xl bg-surface-container-low p-space-sm"
                      >
                        <h3 className="break-words font-label-md text-label-md font-bold text-on-surface">
                          {label}
                        </h3>
                        {mkt ? (
                          <div className="flex flex-wrap items-center gap-1.5 font-label-xs text-label-xs text-on-surface-variant">
                            <VerificationChip status={mkt.verification_status ?? 'unverified'} />
                            <span>
                              {mkt.state?.name ? `${mkt.state.name} · ` : ''}
                              <DistrictLine
                                district={mkt.district}
                                district_status={mkt.district_status ?? 'unresolved'}
                                source_district_label={mkt.source_district_label}
                              />
                            </span>
                          </div>
                        ) : (
                          <p className="font-label-xs text-label-xs text-on-surface-variant">
                            All matching mandis in active filter scope (all market records
                            unverified)
                          </p>
                        )}
                        <p className="font-metric-md text-metric-md font-extrabold text-primary">
                          {!compatible || stats.mixed_units
                            ? 'Not comparable'
                            : formatRupees(
                                stats.representative_modal_price !== undefined
                                  ? stats.representative_modal_price
                                  : stats.avg_modal_price,
                              )}
                        </p>
                        <p className="font-label-xs text-label-xs text-on-surface-variant">
                          {stats.representative_modal_price !== undefined
                            ? 'Daily median modal'
                            : 'Avg modal'}{' '}
                          · {describeUnitProvenance(stats)}
                        </p>
                        {stats.high_intraday_dispersion ? (
                          <Chip icon="warning" tone="caution">
                            Multiple lots (&gt;20% spread)
                            {stats.representative_min_price !== null &&
                            stats.representative_min_price !== undefined &&
                            stats.representative_max_price !== null &&
                            stats.representative_max_price !== undefined
                              ? `: ${formatRupees(stats.representative_min_price)}–${formatRupees(stats.representative_max_price)}`
                              : ''}
                          </Chip>
                        ) : null}
                        <p className="font-label-xs text-label-xs text-on-surface-variant">
                          Min – max:{' '}
                          {!compatible || stats.mixed_units || stats.observation_count === 0
                            ? '—'
                            : `${formatRupees(stats.min_price)} – ${formatRupees(stats.max_price)}`}{' '}
                          · {formatCount(stats.observation_count)} rows across{' '}
                          {formatCount(stats.market_count)}{' '}
                          {stats.market_count === 1 ? 'mandi' : 'mandis'}
                        </p>
                        <p className="font-label-xs text-label-xs text-outline">
                          Latest record: {formatDate(stats.last_observed_date)}
                        </p>
                      </article>
                    ))}
                  </div>
                </div>
              );
            }}
          </DataState>
        )}
      </Card>

      <CoverageOverview
        coverageState={coverage}
        statesState={states}
        mandiCommodities={mandiCommodities}
      />

      <DataQualityPanel
        coverage={cov}
        states={states.status === 'ready' ? states.data.items : []}
      />

      <Card aria-labelledby="observations-heading" className="flex flex-col gap-space-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="observations-heading"
            className="font-headline-sm text-headline-sm font-extrabold"
          >
            Observed mandi records
          </h2>
          <HistoricalBadge>Mandi-level · provenance preserved</HistoricalBadge>
        </div>
        <p className="font-label-xs text-label-xs text-on-surface-variant">
          {hasVerifiedApiUpdates
            ? 'Every row distinguishes historical archive files from official government API batches, alongside market verification status, district resolution status, and unit basis.'
            : 'Every row displays its market verification status, district resolution status, and unit basis as stored in the historical archive.'}
        </p>

        <DataState
          state={{
            status:
              catalogue.status === 'error'
                ? 'error'
                : catalogue.status === 'loading'
                  ? 'loading'
                  : noMandiCommodities
                    ? 'ready'
                    : observations.status,
            data: noMandiCommodities ? [] : observations.items,
            reason: catalogue.status === 'error' ? catalogue.reason : observations.reason,
            needs: '',
            retry: catalogue.status === 'error' ? catalogue.retry : observations.retry,
          }}
          icon="payments"
          skeleton={
            <div className="grid gap-space-sm">
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
            </div>
          }
        >
          {(rows) =>
            rows.length === 0 ? (
              <EmptyState
                icon="event_busy"
                message={`No mandi observations match these filters between ${formatDate(win?.from)} and ${formatDate(win?.to)}. State-level prices are not shown in their place.`}
              />
            ) : (
              <div className="flex flex-col gap-space-sm">
                {rows.map((row) => (
                  <MandiObservationCard key={row.id} row={row} />
                ))}
                <LoadMore pager={observations} noun="observations" />
              </div>
            )
          }
        </DataState>
      </Card>

      <Card aria-labelledby="provenance-heading" className="flex flex-col gap-space-sm">
        <h2 id="provenance-heading" className="font-headline-sm text-headline-sm font-extrabold">
          Data boundaries and interpretation
        </h2>
        <ul className="grid grid-cols-1 gap-space-sm sm:grid-cols-2 font-body-sm text-body-sm text-on-surface-variant">
          <li className="rounded-xl bg-surface-container-low p-space-sm">
            {hasVerifiedApiUpdates ? (
              <>
                <strong className="text-on-surface">Historical + batch records, not live:</strong>{' '}
                Endpoints serve historical archive files and official data.gov.in daily batches (
                <code>meta.is_live = false</code>) — never live exchange quotes, forecasts, or
                advisory recommendations.
              </>
            ) : (
              <>
                <strong className="text-on-surface">Historical snapshot, not live:</strong> All
                endpoints return historical archive files (<code>meta.is_live = false</code>). No
                live mandi feed, forecast, or advisory engine is active.
              </>
            )}
          </li>
          <li className="rounded-xl bg-surface-container-low p-space-sm">
            <strong className="text-on-surface">District resolution &amp; verification:</strong>{' '}
            Market records are currently <code>unverified</code>. District-unresolved markets show{' '}
            <code>District unresolved</code> alongside their raw source label.
          </li>
          <li className="rounded-xl bg-surface-container-low p-space-sm">
            <strong className="text-on-surface">Assumed INR/quintal units:</strong> Mandi records
            carry <code>assumed_from_documentation</code> because source files omit explicit price
            units.
          </li>
          <li className="rounded-xl bg-surface-container-low p-space-sm">
            <strong className="text-on-surface">No missing-day fabrication:</strong> Days without
            archive records stay blank; state-level series are never used as mandi substitutes.
          </li>
        </ul>
      </Card>
    </div>
  );
}
