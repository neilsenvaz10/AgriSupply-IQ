import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Chip, DistrictLine, VerificationChip } from '../components/market/historical';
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
  SkeletonCard,
  UnavailableAction,
} from '../components/ui/primitives';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useAuth } from '../services/auth/context';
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
import { isForecastCommodity } from '../services/agri/forecastCommodities';
import { formatDate, formatWholeRupees } from '../services/agri/format';
import {
  MAX_ALLOCATION_MARKETS,
  MIN_ALLOCATION_MARKETS,
  computeAllocationPlan,
  extractForecastHorizon,
  rebalancePercentages,
} from '../services/agri/harvestAllocation';

const STRATEGIES = [
  { value: 'conservative', label: 'Conservative', caption: 'Capped 50%' },
  { value: 'balanced', label: 'Balanced', caption: 'Capped 65%' },
  { value: 'aggressive', label: 'Aggressive', caption: 'Max net' },
];

const PRICE_BASIS_OPTIONS = [
  { value: 'observed', label: 'Observed median' },
  { value: 'forecast_1d', label: '+1d AI est.' },
  { value: 'forecast_3d', label: '+3d AI est.' },
  { value: 'forecast_7d', label: '+7d AI est.' },
];

const DONUT_COLORS = ['#006c32', '#0b7285', '#b45309', '#4f46e5', '#64748b'];

const formatQtl = (/** @type {number} */ v) =>
  `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v)} qtl`;

const formatInr2 = (/** @type {number} */ v) =>
  `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(v)}`;

const formatSignedWhole = (/** @type {number} */ v) => {
  const abs = formatWholeRupees(Math.abs(v));
  return v > 0 ? `+${abs}` : v < 0 ? `−${abs}` : abs;
};

/**
 * Fetches validated AI forecast data for one selected mandi using the existing read-only hook and
 * reports updates cleanly back to the page state.
 */
function MandiForecastBridge({ commodityId, marketId, enabled, onUpdate }) {
  const query = useMandiForecast({ commodityId, marketId, horizons: '1,3,7' }, { enabled });
  useEffect(() => {
    if (!enabled) {
      onUpdate(marketId, null);
      return;
    }
    if (query.status === 'ready') onUpdate(marketId, query.data.result);
    else if (query.status === 'error') onUpdate(marketId, null);
  }, [enabled, marketId, query.status, query.data, onUpdate]);
  return null;
}

/** Accessible SVG donut chart driven solely by computed allocation percentages. */
function AllocationDonut({ rows }) {
  const priced = rows.filter((r) => r.allocationPct > 0);
  const radius = 14;
  const circumference = 2 * Math.PI * radius;
  const segments = priced.reduce((acc, r, idx) => {
    const len = (r.allocationPct / 100) * circumference;
    const start = acc.length > 0 ? acc[acc.length - 1].end : 0;
    acc.push({
      marketId: r.marketId,
      len,
      dashOffset: -start,
      end: start + len,
      color: DONUT_COLORS[idx % DONUT_COLORS.length],
    });
    return acc;
  }, /** @type {Array<{ marketId: string, len: number, dashOffset: number, end: number, color: string }>} */ ([]));

  return (
    <div className="flex flex-col items-center gap-3">
      <div
        className="relative h-44 w-44"
        role="img"
        aria-label={
          priced.length > 0
            ? `Allocation split: ${priced.map((r) => `${r.marketName} ${r.allocationPct}%`).join(', ')}`
            : 'Allocation chart: no allocation available'
        }
      >
        <svg className="h-full w-full -rotate-90" viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r={radius} fill="none" stroke="#eceeec" strokeWidth="5" />
          {segments.map((seg) => (
            <circle
              key={seg.marketId}
              cx="18"
              cy="18"
              r={radius}
              fill="none"
              stroke={seg.color}
              strokeWidth="5"
              strokeDasharray={`${seg.len} ${circumference}`}
              strokeDashoffset={seg.dashOffset}
            />
          ))}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          {priced.length > 0 ? (
            <>
              <span className="font-headline-sm text-headline-sm font-extrabold text-on-surface">
                {priced.length} {priced.length === 1 ? 'mandi' : 'mandis'}
              </span>
              <span className="font-label-xs text-label-xs text-on-surface-variant">
                100% split
              </span>
            </>
          ) : (
            <span className="font-label-md text-label-md text-outline">
              —<span className="block font-label-xs text-label-xs">no allocation</span>
            </span>
          )}
        </div>
      </div>
      {priced.length > 0 ? (
        <ul className="flex w-full flex-col gap-1.5 font-label-xs text-label-xs">
          {priced.map((r, idx) => (
            <li key={r.marketId} className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: DONUT_COLORS[idx % DONUT_COLORS.length] }}
                />
                <span className="truncate font-semibold text-on-surface">{r.marketName}</span>
              </span>
              <span className="shrink-0 whitespace-nowrap font-bold tabular-nums text-on-surface-variant">
                {r.allocationPct}%
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Smart Harvest Allocation MVP (Step 2).
 * Connects directly to existing read-only market & forecast endpoints with zero new backend
 * tables or invented distances/fees/capacities. Retains PreviewBadge pending full OTP QA.
 */
export function AllocatePage() {
  useDocumentTitle('Harvest allocation');
  const { status: authStatus, sessionEpoch = 0 } = useAuth();
  return <AllocatePageInner key={`${authStatus}:${sessionEpoch}`} />;
}

function AllocatePageInner() {
  const profileQuery = useOptionalProfile();
  const profile = profileQuery.status === 'ready' ? profileQuery.profile : null;

  const catalogue = useCommodityCatalogue();
  const states = useStates();

  const [commodityEdit, setCommodityEdit] = useState(/** @type {string | null} */ (null));
  const [stateEdit, setStateEdit] = useState(/** @type {string | null} */ (null));
  const [districtEdit, setDistrictEdit] = useState(/** @type {string | null} */ (null));
  const [marketSearch, setMarketSearch] = useState('');
  const [pickerMarketId, setPickerMarketId] = useState('');
  const [selectedMarkets, setSelectedMarkets] = useState(
    /** @type {Array<{ id: string, name: string, stateName: string }>} */ ([]),
  );
  const [quantityText, setQuantityText] = useState('');
  const [strategy, setStrategy] = useState(
    /** @type {'conservative' | 'balanced' | 'aggressive'} */ ('balanced'),
  );
  const [priceBasis, setPriceBasis] = useState(
    /** @type {'observed' | 'forecast_1d' | 'forecast_3d' | 'forecast_7d'} */ ('observed'),
  );
  const [costsByMarket, setCostsByMarket] = useState(
    /** @type {Record<string, { transport: string, handling: string, otherFees: string }>} */ ({}),
  );
  const [manualPctByMarket, setManualPctByMarket] = useState(
    /** @type {Record<string, number> | null} */ (null),
  );
  const [forecastsByMarket, setForecastsByMarket] = useState(
    /** @type {Record<string, any>} */ ({}),
  );

  const handleForecastUpdate = useCallback((marketId, result) => {
    setForecastsByMarket((prev) => {
      if (prev[marketId] === result) return prev;
      return { ...prev, [marketId]: result };
    });
  }, []);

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
  const effectivePriceBasis = forecastSupported ? priceBasis : 'observed';

  const stateId = stateEdit ?? profile?.state?.id ?? '';
  const districtId = districtEdit ?? (stateEdit === null ? (profile?.district?.id ?? '') : '');

  const districts = useDistricts(stateId);
  const directory = useMarketDirectory({
    stateId,
    districtId,
    q: marketSearch.trim(),
  });
  const eligibleQuery = useEligibleForecastMarkets(
    { commodityId, stateId, districtId },
    { enabled: Boolean(commodityId && forecastSupported), pageSize: 12 },
  );

  const selectedIds = selectedMarkets.map((m) => m.id);
  const compareQuery = useCompareMandiPrices(
    { commodityId, marketIds: selectedIds },
    { enabled: Boolean(commodityId && selectedIds.length >= MIN_ALLOCATION_MARKETS) },
  );

  const comparisonData = compareQuery.status === 'ready' ? compareQuery.data.data : null;

  const plan = useMemo(() => {
    if (!comparisonData) return null;
    return computeAllocationPlan({
      items: comparisonData.markets,
      costsByMarket,
      forecastsByMarket: forecastSupported ? forecastsByMarket : {},
      quantityText,
      strategy,
      priceBasis: effectivePriceBasis,
      manualPctByMarket,
    });
  }, [
    comparisonData,
    costsByMarket,
    forecastsByMarket,
    forecastSupported,
    quantityText,
    strategy,
    effectivePriceBasis,
    manualPctByMarket,
  ]);

  const addMarket = (/** @type {{ id: string, name: string, stateName: string }} */ m) => {
    setManualPctByMarket(null);
    setSelectedMarkets((prev) => {
      if (prev.length >= MAX_ALLOCATION_MARKETS || prev.some((x) => x.id === m.id)) return prev;
      return [...prev, m];
    });
  };

  const removeMarket = (/** @type {string} */ id) => {
    setManualPctByMarket(null);
    setSelectedMarkets((prev) => prev.filter((x) => x.id !== id));
  };

  const setCost = (
    /** @type {string} */ marketId,
    /** @type {'transport' | 'handling' | 'otherFees'} */ field,
    /** @type {string} */ value,
  ) => {
    setCostsByMarket((prev) => ({
      ...prev,
      [marketId]: {
        transport: prev[marketId]?.transport ?? '',
        handling: prev[marketId]?.handling ?? '',
        otherFees: prev[marketId]?.otherFees ?? '',
        [field]: value,
      },
    }));
  };

  const handleSliderChange = (/** @type {string} */ marketId, /** @type {number} */ pct) => {
    if (!plan) return;
    const current = Object.fromEntries(plan.rows.map((r) => [r.marketId, r.allocationPct]));
    setManualPctByMarket(rebalancePercentages(current, marketId, pct, plan.pricedIds));
  };

  const commodityOptions = mandiCommodities.map((c) => ({
    value: c.id,
    label: isForecastCommodity(c.name)
      ? `${c.name} (observed + AI forecast)`
      : `${c.name} (observed only)`,
  }));
  const stateOptions =
    states.status === 'ready' ? states.data.items.map((s) => ({ value: s.id, label: s.name })) : [];
  const districtOptions =
    districts.status === 'ready'
      ? districts.data.items.map((d) => ({ value: d.id, label: d.name }))
      : [];
  const marketOptions =
    directory.status === 'ready'
      ? directory.items.map((m) => ({
          value: m.id,
          label: `${m.name} (${m.district?.name ?? m.state.name})`,
        }))
      : [];

  const handleAddFromSelect = () => {
    if (!pickerMarketId || directory.status !== 'ready') return;
    const found = directory.items.find((m) => m.id === pickerMarketId);
    if (!found) return;
    addMarket({ id: found.id, name: found.name, stateName: found.state.name });
    setPickerMarketId('');
  };

  const activeHorizonDays =
    effectivePriceBasis === 'forecast_1d'
      ? 1
      : effectivePriceBasis === 'forecast_3d'
        ? 3
        : effectivePriceBasis === 'forecast_7d'
          ? 7
          : null;

  return (
    <div className="flex flex-col gap-space-md">
      {/* Hidden hook bridges to fetch validated AI forecasts for selected Potato/Onion/Wheat mandis */}
      {forecastSupported
        ? selectedMarkets.map((m) => (
            <MandiForecastBridge
              key={`${commodityId}:${m.id}`}
              commodityId={commodityId}
              marketId={m.id}
              enabled={Boolean(commodityId && selectedMarkets.length >= MIN_ALLOCATION_MARKETS)}
              onUpdate={handleForecastUpdate}
            />
          ))
        : null}

      <Breadcrumbs
        items={[
          { label: 'Dashboard', to: '/dashboard' },
          { label: 'Plan' },
          { label: 'Harvest allocation' },
        ]}
      />
      <PageHeader
        icon="pie_chart"
        title="Optimal Harvest Distribution"
        subtitle="Split a harvest across 2 to 5 mandis using verified daily medians, optional AI forecasts, and your own entered costs."
        badge={<PreviewBadge>Preview — live data connected</PreviewBadge>}
      />

      <InfoBanner icon="info">
        All splits are <strong>transparent heuristic estimates — never guaranteed returns</strong>.
        Observed prices are delayed historical reports (not live bids). Transport distances, freight
        rates, fees, capacity, spoilage, and crash-risk probabilities are{' '}
        <strong>never invented or pre-filled</strong>.
      </InfoBanner>

      {/* 1. Crop, Geography & 2..5 Mandis */}
      <Card aria-labelledby="lot-heading" className="flex flex-col gap-space-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="lot-heading" className="font-headline-sm text-headline-sm font-extrabold">
            1. Choose crop and 2–5 mandis
          </h2>
          {forecastSupported ? (
            <Chip icon="query_stats">Observed + AI forecast available</Chip>
          ) : selectedCommodity ? (
            <Chip icon="history">Observed prices only (no validated forecast)</Chip>
          ) : null}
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
              setPriceBasis('observed');
              setManualPctByMarket(null);
              setForecastsByMarket({});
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
              setStateEdit(val);
              setDistrictEdit('');
              setPickerMarketId('');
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
            onChange={(val) => {
              setDistrictEdit(val);
              setPickerMarketId('');
            }}
          />
          <SearchField
            label="Find a mandi"
            value={marketSearch}
            onChange={setMarketSearch}
            placeholder="Search mandi name…"
          />
        </div>

        <div className="grid grid-cols-1 gap-space-sm lg:grid-cols-2">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <RegistrySelect
                label="Mandi"
                placeholder={
                  directory.status === 'loading'
                    ? 'Loading mandis…'
                    : directory.status === 'error'
                      ? 'Mandis unavailable'
                      : marketOptions.length > 0
                        ? 'Select a mandi to add'
                        : 'No matching mandis'
                }
                unavailable={directory.status !== 'ready' || marketOptions.length === 0}
                unavailableNote={
                  directory.status === 'error'
                    ? 'Could not load mandis.'
                    : directory.status === 'loading'
                      ? 'Loading mandi directory…'
                      : 'Adjust filters to find a mandi.'
                }
                options={marketOptions}
                value={pickerMarketId}
                onChange={setPickerMarketId}
              />
            </div>
            <button
              type="button"
              disabled={
                !pickerMarketId ||
                selectedMarkets.length >= MAX_ALLOCATION_MARKETS ||
                selectedMarkets.some((m) => m.id === pickerMarketId)
              }
              onClick={handleAddFromSelect}
              className="min-h-[44px] shrink-0 rounded-xl bg-primary px-4 font-label-sm text-label-sm font-bold text-on-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              Add mandi
            </button>
          </div>

          {forecastSupported ? (
            <div className="flex flex-col gap-2 rounded-xl bg-surface-container-low p-space-sm">
              <span className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                Forecast-ready {selectedCommodity?.name} mandis (quick pick)
              </span>
              {eligibleQuery.status === 'loading' ? (
                <div aria-busy="true" aria-label="Loading forecast-ready mandis">
                  <SkeletonCard lines={2} />
                </div>
              ) : eligibleQuery.status === 'error' ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-error-container/40 px-3 py-2 font-label-sm text-label-sm text-on-error-container"
                >
                  <span>
                    {eligibleQuery.reason || 'Could not load forecast-ready mandis right now.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => eligibleQuery.retry()}
                    className="min-h-[36px] shrink-0 rounded-lg bg-surface-container-lowest px-3 font-label-xs text-label-xs font-bold text-on-surface shadow-sm"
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
                  No forecast-ready mandis in the selected filters.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {eligibleQuery.items.slice(0, 6).map((item) => {
                    const m = item.market;
                    const added = selectedMarkets.some((x) => x.id === m.id);
                    const full = selectedMarkets.length >= MAX_ALLOCATION_MARKETS;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={added || full}
                        onClick={() =>
                          addMarket({ id: m.id, name: m.name, stateName: m.state.name })
                        }
                        className={`min-h-[36px] rounded-lg px-2.5 py-1.5 font-label-xs text-label-xs font-semibold transition-colors ${
                          added
                            ? 'bg-primary text-on-primary'
                            : 'bg-surface-container-lowest text-on-surface shadow-sm hover:bg-primary/10 disabled:cursor-not-allowed disabled:opacity-50'
                        }`}
                      >
                        {added ? '✓ ' : '+ '}
                        {m.name} ({m.district?.name ?? m.state.name})
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col justify-center rounded-xl bg-surface-container-low p-space-sm">
              <span className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                Forecast availability
              </span>
              <p className="mt-1 font-label-sm text-label-sm text-on-surface-variant">
                {selectedCommodity?.name ?? 'This crop'} uses historical observed prices only. AI
                forecasts are enabled for Potato, Onion and Wheat.
              </p>
            </div>
          )}
        </div>

        {/* Selected Mandis Chips */}
        <div className="flex flex-col gap-2 pt-1">
          <span className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
            Selected mandis ({selectedMarkets.length}/{MAX_ALLOCATION_MARKETS})
          </span>
          {selectedMarkets.length === 0 ? (
            <p className="font-label-sm text-label-sm text-on-surface-variant">
              Add at least {MIN_ALLOCATION_MARKETS} mandis to compute a harvest split.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {selectedMarkets.map((m) => (
                <span
                  key={m.id}
                  className="inline-flex items-center gap-1.5 rounded-full bg-surface-container-high pl-3 pr-1 font-label-sm text-label-sm font-semibold text-on-surface"
                >
                  <span>
                    {m.name} <span className="text-on-surface-variant">({m.stateName})</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${m.name}`}
                    onClick={() => removeMarket(m.id)}
                    className="flex h-9 w-9 min-h-[36px] min-w-[36px] items-center justify-center rounded-full text-on-surface-variant hover:bg-error-container/50 hover:text-on-error-container"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      </Card>

      {/* 2. Harvest Quantity, Strategy & Price Basis */}
      <Card aria-labelledby="strategy-heading" className="flex flex-col gap-space-sm">
        <h2 id="strategy-heading" className="font-headline-sm text-headline-sm font-extrabold">
          2. Harvest lot &amp; allocation strategy
        </h2>
        <div className="grid grid-cols-1 gap-space-sm lg:grid-cols-12">
          <label className="flex flex-col gap-1 font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant lg:col-span-3">
            Total harvest (quintals)
            <input
              type="number"
              inputMode="decimal"
              min="0.01"
              step="any"
              placeholder="e.g. 50"
              value={quantityText}
              onChange={(e) => setQuantityText(e.target.value)}
              className="min-h-[44px] w-full rounded-xl bg-surface-container-lowest px-3 font-label-md text-label-md font-normal text-on-surface shadow-sm"
            />
          </label>
          <div className="flex flex-col gap-1 lg:col-span-5">
            <span className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
              Allocation strategy
            </span>
            <SegmentedControl
              label="Allocation strategy"
              name="strategy"
              options={STRATEGIES}
              value={strategy}
              onChange={(val) => {
                setStrategy(/** @type {'conservative' | 'balanced' | 'aggressive'} */ (val));
                setManualPctByMarket(null);
              }}
            />
          </div>
          <div className="flex flex-col gap-1 lg:col-span-4">
            <span className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
              Price basis
            </span>
            <SegmentedControl
              label="Price basis"
              name="price-basis"
              options={
                forecastSupported
                  ? PRICE_BASIS_OPTIONS
                  : [{ value: 'observed', label: 'Observed median' }]
              }
              value={effectivePriceBasis}
              onChange={(val) => {
                setPriceBasis(
                  /** @type {'observed' | 'forecast_1d' | 'forecast_3d' | 'forecast_7d'} */ (val),
                );
                setManualPctByMarket(null);
              }}
            />
          </div>
        </div>
        {plan?.quantityError && quantityText.trim() !== '' ? (
          <p role="alert" className="font-label-xs text-label-xs font-semibold text-error">
            {plan.quantityError}
          </p>
        ) : null}
        {effectivePriceBasis !== 'observed' ? (
          <p className="font-label-xs text-label-xs font-semibold text-on-tertiary-fixed-variant">
            AI estimate — not guaranteed. Mandis without a validated forecast for this horizon
            automatically fall back to their latest historical observed daily median.
          </p>
        ) : null}
      </Card>

      {/* 3. Donut Chart, KPIs & Per-Mandi Sliders */}
      <div className="grid grid-cols-1 gap-space-md lg:grid-cols-12">
        <div className="flex flex-col gap-space-md lg:col-span-4">
          <Card aria-labelledby="split-heading" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="split-heading" className="font-headline-sm text-headline-sm font-extrabold">
                Dispatch split
              </h2>
              {plan?.isManual ? (
                <button
                  type="button"
                  onClick={() => setManualPctByMarket(null)}
                  className="min-h-[36px] rounded-lg bg-surface-container-high px-2.5 font-label-xs text-label-xs font-bold text-on-surface"
                >
                  Reset to suggested split
                </button>
              ) : null}
            </div>
            {compareQuery.status === 'loading' ? (
              <div aria-busy="true" aria-label="Loading mandi comparison prices">
                <SkeletonCard lines={4} />
              </div>
            ) : compareQuery.status === 'error' ? (
              <div
                role="alert"
                className="flex flex-col gap-2 rounded-xl bg-error-container/40 p-3 font-label-sm text-label-sm text-on-error-container"
              >
                <span>{compareQuery.reason || 'Could not load prices for selected mandis.'}</span>
                <button
                  type="button"
                  onClick={() => compareQuery.retry?.()}
                  className="min-h-[36px] self-start rounded-lg bg-surface-container-lowest px-3 font-label-xs text-label-xs font-bold text-on-surface shadow-sm"
                >
                  Retry
                </button>
              </div>
            ) : (
              <AllocationDonut rows={plan?.rows ?? []} />
            )}
          </Card>

          <dl className="grid grid-cols-1 gap-space-sm sm:grid-cols-3 lg:grid-cols-1">
            <div className="flex flex-col rounded-2xl bg-surface-container-lowest p-4 shadow-sm">
              <dt className="font-label-xs text-label-xs font-bold uppercase text-on-surface-variant">
                Total estimated net proceeds
              </dt>
              <dd className="whitespace-nowrap font-metric-lg text-metric-lg tabular-nums text-primary">
                {plan?.ok && plan.totalNetProceedsInr !== null ? (
                  formatWholeRupees(plan.totalNetProceedsInr)
                ) : (
                  <>
                    <span aria-hidden="true">—</span>
                    <span className="sr-only">Not available</span>
                  </>
                )}
              </dd>
            </div>
            <div className="flex flex-col rounded-2xl bg-surface-container-lowest p-4 shadow-sm">
              <dt className="font-label-xs text-label-xs font-bold uppercase text-on-surface-variant">
                vs best single mandi
              </dt>
              <dd className="whitespace-nowrap font-metric-lg text-metric-lg tabular-nums text-on-surface">
                {plan?.ok && plan.deltaVsBestSingleInr !== null ? (
                  formatSignedWhole(plan.deltaVsBestSingleInr)
                ) : (
                  <>
                    <span aria-hidden="true">—</span>
                    <span className="sr-only">Not available</span>
                  </>
                )}
              </dd>
              {plan?.ok && plan.bestSingleMandi ? (
                <span className="font-label-xs text-label-xs text-on-surface-variant">
                  Best single: {plan.bestSingleMandi.marketName} (
                  {formatWholeRupees(plan.bestSingleMandi.netProceedsInr)})
                </span>
              ) : null}
            </div>
            <div className="flex flex-col rounded-2xl bg-surface-container-lowest p-4 shadow-sm">
              <dt className="font-label-xs text-label-xs font-bold uppercase text-on-surface-variant">
                Total entered costs
              </dt>
              <dd className="whitespace-nowrap font-metric-lg text-metric-lg tabular-nums text-on-surface">
                {plan?.ok && plan.totalCostsInr !== null ? (
                  `−${formatWholeRupees(plan.totalCostsInr)}`
                ) : (
                  <>
                    <span aria-hidden="true">—</span>
                    <span className="sr-only">Not available</span>
                  </>
                )}
              </dd>
            </div>
          </dl>
        </div>

        <section
          aria-labelledby="allocations-heading"
          className="flex flex-col gap-space-sm lg:col-span-8"
        >
          <h2 id="allocations-heading" className="font-headline-sm text-headline-sm font-extrabold">
            Mandi allocations
          </h2>

          {selectedMarkets.length < MIN_ALLOCATION_MARKETS ? (
            <EmptyState
              icon="pie_chart"
              title="Select at least 2 mandis"
              message="Choose 2 to 5 mandis above and enter your harvest quantity to compare splits, costs, and estimated net proceeds."
            />
          ) : compareQuery.status === 'loading' ? (
            <div className="grid gap-space-sm" aria-busy="true">
              <SkeletonCard lines={4} />
              <SkeletonCard lines={4} />
            </div>
          ) : compareQuery.status === 'error' ? (
            <EmptyState
              icon="cloud_off"
              title="Could not load mandi prices"
              message="Use the Retry button beside Dispatch split to reload comparison prices."
            />
          ) : plan ? (
            <>
              {plan.hasDateMismatch ? (
                <div
                  role="status"
                  className="rounded-xl bg-tertiary-fixed/40 px-3 py-2 font-label-xs text-label-xs font-semibold text-on-tertiary-fixed-variant"
                >
                  Date mismatch: selected mandi reports span {plan.dateMismatchDays} days. Prices
                  from different days may not reflect the same market conditions.
                </div>
              ) : null}

              {plan.rows.map((row, idx) => {
                const rawCost = costsByMarket[row.marketId] ?? {
                  transport: '',
                  handling: '',
                  otherFees: '',
                };
                const costErr = plan.costErrorsByMarket[row.marketId];
                const forecastObj = forecastsByMarket[row.marketId] ?? null;
                const displayForecast =
                  forecastSupported && forecastObj
                    ? extractForecastHorizon(forecastObj, activeHorizonDays ?? 7)
                    : null;

                return (
                  <Card key={row.marketId} className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            aria-hidden="true"
                            className="h-3 w-3 shrink-0 rounded-full"
                            style={{ backgroundColor: DONUT_COLORS[idx % DONUT_COLORS.length] }}
                          />
                          <h3 className="font-headline-sm text-headline-sm font-extrabold text-on-surface">
                            {row.marketName}
                          </h3>
                          <span
                            className={`rounded-full px-2 py-0.5 font-label-xs text-label-xs font-bold uppercase tracking-wide ${
                              row.priceSource === 'ai_forecast'
                                ? 'bg-tertiary-fixed text-on-tertiary-fixed-variant'
                                : 'bg-primary/15 text-primary'
                            }`}
                          >
                            {row.priceSource === 'ai_forecast'
                              ? 'AI estimate — not guaranteed'
                              : 'Historical observed'}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <span className="font-label-xs text-label-xs text-on-surface-variant">
                            {row.stateName}
                          </span>
                          <DistrictLine
                            district={row.item.market.district ?? null}
                            district_status={row.item.market.district_status ?? 'unresolved'}
                            source_district_label={row.item.market.source_district_label}
                          />
                          <VerificationChip
                            status={row.item.market.verification_status ?? 'unverified'}
                          />
                        </div>
                      </div>

                      <div className="text-right">
                        <p className="shrink-0 whitespace-nowrap font-headline-md text-headline-md font-extrabold tabular-nums text-primary">
                          {row.allocationPct}%
                        </p>
                        <p className="shrink-0 whitespace-nowrap font-label-sm text-label-sm font-bold tabular-nums text-on-surface">
                          {plan.quantityQtl !== null ? formatQtl(row.allocatedQtl) : 'Enter qtl'}
                        </p>
                      </div>
                    </div>

                    {row.activePricePerQtl === null ? (
                      <p className="rounded-lg bg-surface-container-low px-3 py-2 font-label-sm text-label-sm text-on-surface-variant">
                        No valid historical observed price available for this crop — excluded from
                        split (0%).
                      </p>
                    ) : (
                      <>
                        {/* Interactive Allocation Slider */}
                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor={`alloc-slider-${row.marketId}`}
                            className="flex justify-between font-label-xs text-label-xs font-semibold text-on-surface-variant"
                          >
                            <span>Adjust allocation share for {row.marketName}</span>
                            <span className="tabular-nums">{row.allocationPct}%</span>
                          </label>
                          <input
                            id={`alloc-slider-${row.marketId}`}
                            type="range"
                            min="0"
                            max="100"
                            step="1"
                            value={row.allocationPct}
                            disabled={plan.pricedCount < 2}
                            onChange={(e) =>
                              handleSliderChange(row.marketId, Number(e.target.value))
                            }
                            className="h-2 min-h-[28px] w-full cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
                          />
                        </div>

                        {/* Observed price metadata & warnings */}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-label-xs text-label-xs text-on-surface-variant">
                          <span>
                            Price used:{' '}
                            <strong className="text-on-surface">
                              {formatInr2(row.activePricePerQtl)}/qtl
                            </strong>
                          </span>
                          {row.observedDate ? (
                            <span>Report date: {formatDate(row.observedDate)}</span>
                          ) : null}
                          {row.quoteCount !== null ? (
                            <span>
                              {row.quoteCount} {row.quoteCount === 1 ? 'quote' : 'quotes'}
                            </span>
                          ) : null}
                          {row.spreadPct !== null ? (
                            <span className={row.highDispersion ? 'font-bold text-error' : ''}>
                              Spread: {row.spreadPct.toFixed(1)}%
                              {row.highDispersion ? ' (high >20%)' : ''}
                            </span>
                          ) : null}
                        </div>

                        {row.isStale ? (
                          <p
                            role="status"
                            className="rounded-lg bg-tertiary-fixed/40 px-2.5 py-1.5 font-label-xs text-label-xs text-on-tertiary-fixed-variant"
                          >
                            <strong>Older report ({row.ageDays} days old):</strong> confirm current
                            mandi rates before dispatching.
                          </p>
                        ) : null}
                        {row.forecastFallback ? (
                          <p className="rounded-lg bg-surface-container-low px-2.5 py-1.5 font-label-xs text-label-xs text-on-surface-variant">
                            No eligible AI forecast for this mandi/horizon — using historical
                            observed daily median instead.
                          </p>
                        ) : null}

                        {/* Separate AI Forecast Snippet */}
                        {forecastSupported && displayForecast ? (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-tertiary-fixed/25 px-3 py-2 font-label-xs text-label-xs">
                            <div>
                              <span className="font-bold uppercase tracking-wide text-on-tertiary-fixed-variant">
                                +{displayForecast.horizonDays}d AI estimate (not guaranteed):{' '}
                              </span>
                              <strong className="text-on-surface">
                                {formatWholeRupees(displayForecast.pointPrice)}
                              </strong>{' '}
                              <span className="text-on-surface-variant">
                                · 80% band {formatWholeRupees(displayForecast.lowerPrice)} –{' '}
                                {formatWholeRupees(displayForecast.upperPrice)} · Cutoff{' '}
                                {formatDate(displayForecast.cutoffDate)}
                              </span>
                            </div>
                            <Link
                              to={`/forecast?commodity_id=${commodityId}&market_id=${row.marketId}`}
                              className="font-semibold text-primary underline"
                            >
                              Full forecast
                            </Link>
                          </div>
                        ) : null}

                        {/* Optional Farmer-Entered Costs (blank by default) */}
                        <div className="grid grid-cols-1 gap-space-xs sm:grid-cols-3">
                          <label className="flex flex-col gap-1 font-label-xs text-label-xs text-on-surface-variant">
                            Transport (INR/qtl)
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              max="5000"
                              step="0.01"
                              placeholder="Optional"
                              aria-label={`${row.marketName} transport cost (INR/qtl)`}
                              value={rawCost.transport}
                              onChange={(e) => setCost(row.marketId, 'transport', e.target.value)}
                              className="min-h-[44px] w-full rounded-xl bg-surface-container-low px-3 font-label-sm text-label-sm text-on-surface"
                            />
                          </label>
                          <label className="flex flex-col gap-1 font-label-xs text-label-xs text-on-surface-variant">
                            Handling (INR/qtl)
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              max="5000"
                              step="0.01"
                              placeholder="Optional"
                              aria-label={`${row.marketName} handling cost (INR/qtl)`}
                              value={rawCost.handling}
                              onChange={(e) => setCost(row.marketId, 'handling', e.target.value)}
                              className="min-h-[44px] w-full rounded-xl bg-surface-container-low px-3 font-label-sm text-label-sm text-on-surface"
                            />
                          </label>
                          <label className="flex flex-col gap-1 font-label-xs text-label-xs text-on-surface-variant">
                            Other fees (INR/qtl)
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              max="5000"
                              step="0.01"
                              placeholder="Optional"
                              aria-label={`${row.marketName} other fees (INR/qtl)`}
                              value={rawCost.otherFees}
                              onChange={(e) => setCost(row.marketId, 'otherFees', e.target.value)}
                              className="min-h-[44px] w-full rounded-xl bg-surface-container-low px-3 font-label-sm text-label-sm text-on-surface"
                            />
                          </label>
                        </div>
                        {costErr?.transport || costErr?.handling || costErr?.otherFees ? (
                          <p
                            role="alert"
                            className="font-label-xs text-label-xs font-semibold text-error"
                          >
                            {costErr.transport || costErr.handling || costErr.otherFees}
                          </p>
                        ) : null}

                        {/* Per-mandi financials */}
                        {plan.quantityQtl !== null &&
                        row.grossRevenueInr !== null &&
                        row.totalCostInr !== null &&
                        row.estimatedNetProceedsInr !== null ? (
                          <dl className="grid grid-cols-3 gap-2 rounded-xl bg-surface-container-low px-3 py-2 text-center font-label-xs text-label-xs">
                            <div>
                              <dt className="text-on-surface-variant">Gross</dt>
                              <dd className="shrink-0 whitespace-nowrap font-bold tabular-nums text-on-surface">
                                {formatWholeRupees(row.grossRevenueInr)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-on-surface-variant">Entered costs</dt>
                              <dd className="shrink-0 whitespace-nowrap font-bold tabular-nums text-on-surface">
                                −{formatWholeRupees(row.totalCostInr)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-on-surface-variant">Est. net</dt>
                              <dd className="shrink-0 whitespace-nowrap font-extrabold tabular-nums text-primary">
                                {formatWholeRupees(row.estimatedNetProceedsInr)}
                              </dd>
                            </div>
                          </dl>
                        ) : null}
                      </>
                    )}
                  </Card>
                );
              })}
            </>
          ) : null}

          <Disclosure title="Why this allocation?" icon="lightbulb">
            {plan && plan.rationale.length > 0 ? (
              <ul className="list-disc space-y-1.5 pl-5 font-label-sm text-label-sm text-on-surface-variant">
                {plan.rationale.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : (
              <p>
                Once you choose 2 to 5 mandis, the exact heuristic rules, caps, spread dampening,
                stale-report warnings, and fallback notes appear here.
              </p>
            )}
          </Disclosure>
        </section>
      </div>

      <div className="mx-auto grid w-full max-w-2xl grid-cols-1 gap-space-sm sm:grid-cols-2">
        <UnavailableAction
          icon="qr_code_2"
          reason="Actual mandi gate-pass generation requires verified mandi integration."
        >
          Accept and generate gate passes
        </UnavailableAction>
        <LinkButton to="/simulate" variant="tonal" icon="science">
          Simulate what-if scenarios
        </LinkButton>
      </div>
    </div>
  );
}
