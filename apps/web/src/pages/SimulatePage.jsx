import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Chip, DistrictLine, VerificationChip } from '../components/market/historical';
import { Disclosure, RegistrySelect, SearchField } from '../components/ui/controls';
import {
  Breadcrumbs,
  Card,
  EmptyState,
  InfoBanner,
  PageHeader,
  PreviewBadge,
  SkeletonCard,
  UnavailableAction,
} from '../components/ui/primitives';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useAuth } from '../services/auth/context';
import {
  useCommodityCatalogue,
  useDistricts,
  useEligibleForecastMarkets,
  useMandiForecast,
  useMarketDirectory,
  useOptionalProfile,
  useStates,
} from '../services/agri';
import {
  MAX_PRICE_SHIFT_PCT,
  MAX_STORAGE_LOSS_PCT,
  MIN_PRICE_SHIFT_PCT,
  MIN_STORAGE_LOSS_PCT,
  STALE_OBSERVATION_DAYS,
  buildForecastScenarios,
  computeObservedAgeDays,
  simulateWhatIf,
} from '../services/agri/whatIfSimulator';
import { isForecastCommodity } from '../services/agri/forecastCommodities';
import { formatDate, formatWholeRupees } from '../services/agri/format';

const formatSignedInr = (/** @type {number} */ value) => {
  const abs = formatWholeRupees(Math.abs(value));
  return value > 0 ? `+${abs}` : value < 0 ? `−${abs}` : abs;
};

const formatSignedPct = (/** @type {number} */ value) => {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
};

const formatQtl = (/** @type {number} */ value) =>
  `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(value)} qtl`;

const formatInr2 = (/** @type {number} */ value) =>
  `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(value)}`;

/**
 * What-If Decision Simulator MVP (Milestone 14.6).
 * Strictly read-only client-side scenario tool reusing existing market, forecast, and profile
 * hooks. Never invents distances, freight rates, fees, market capacity, or arrival quantities, and
 * clearly distinguishes HISTORICAL OBSERVED, AI ESTIMATE — NOT GUARANTEED, and HYPOTHETICAL USER
 * ASSUMPTION.
 */
export function SimulatePage() {
  useDocumentTitle('What-if simulator');
  const { status: authStatus, sessionEpoch = 0 } = useAuth();
  // Remount local edits on every sign-in / sign-out / account switch so no state ever leaks across accounts.
  return <SimulatePageInner key={`${authStatus}:${sessionEpoch}`} />;
}

function SimulatePageInner() {
  const profileQuery = useOptionalProfile();
  const profile = profileQuery.status === 'ready' ? profileQuery.profile : null;

  const catalogue = useCommodityCatalogue();
  const states = useStates();

  const [commodityEdit, setCommodityEdit] = useState(/** @type {string | null} */ (null));
  const [stateEdit, setStateEdit] = useState(/** @type {string | null} */ (null));
  const [districtEdit, setDistrictEdit] = useState(/** @type {string | null} */ (null));
  const [marketEdit, setMarketEdit] = useState(/** @type {string | null} */ (null));
  const [marketSearch, setMarketSearch] = useState('');

  // Farmer-entered inputs: quantity and ALL cost fields stay blank by default.
  const [quantityText, setQuantityText] = useState('');
  const [transportText, setTransportText] = useState('');
  const [handlingText, setHandlingText] = useState('');
  const [otherFeesText, setOtherFeesText] = useState('');
  const [priceShiftPct, setPriceShiftPct] = useState(0);
  const [storageLossPct, setStorageLossPct] = useState(0);
  const [scenarioId, setScenarioId] = useState('observed');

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

  const stateId = stateEdit ?? profile?.state?.id ?? '';
  const districtId = districtEdit ?? (stateEdit === null ? (profile?.district?.id ?? '') : '');
  const marketId =
    marketEdit ?? (stateEdit === null && districtEdit === null ? (profile?.market?.id ?? '') : '');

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

  // Single existing read-only call returns BOTH historical observed daily medians (even for
  // Tomato/Rice) AND validated AI forecasts (+1d/+3d/+7d) for Potato, Onion and Wheat.
  const forecastQuery = useMandiForecast(
    { commodityId, marketId, horizons: '1,3,7', windowDays: 90 },
    {
      enabled: Boolean(commodityId && marketId),
      unavailableReason: 'Choose a commodity and mandi to load observed prices.',
    },
  );

  const forecastResult = forecastQuery.status === 'ready' ? forecastQuery.data.result : null;
  const actualsSeries = forecastResult?.actuals?.series ?? [];
  const latestActual = actualsSeries.length > 0 ? actualsSeries[actualsSeries.length - 1] : null;
  const observedPricePerQtl =
    latestActual && Number.isFinite(Number(latestActual.modal_price))
      ? Number(latestActual.modal_price)
      : null;
  const observedAgeDays = computeObservedAgeDays(latestActual?.observed_date);
  const isStaleObserved = observedAgeDays !== null && observedAgeDays > STALE_OBSERVATION_DAYS;

  const forecastScenarios = useMemo(
    () => (forecastSupported ? buildForecastScenarios(forecastResult) : []),
    [forecastSupported, forecastResult],
  );

  const activeForecastScenario = forecastScenarios.find((s) => s.id === scenarioId) ?? null;
  const effectiveScenarioId = activeForecastScenario ? activeForecastScenario.id : 'observed';
  const scenarioPricePerQtl = activeForecastScenario
    ? activeForecastScenario.pricePerQtl
    : observedPricePerQtl;

  const simulation = simulateWhatIf({
    observedPricePerQtl,
    scenarioPricePerQtl,
    quantityText,
    transportText,
    handlingText,
    otherFeesText,
    priceShiftPct,
    storageLossPct,
  });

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

  const hasHypotheticals =
    priceShiftPct !== 0 ||
    storageLossPct !== 0 ||
    Boolean(transportText.trim() || handlingText.trim() || otherFeesText.trim());

  const resetHypotheticals = () => {
    setPriceShiftPct(0);
    setStorageLossPct(0);
    setTransportText('');
    setHandlingText('');
    setOtherFeesText('');
    setScenarioId('observed');
  };

  return (
    <div className="flex flex-col gap-space-md">
      <Breadcrumbs
        items={[
          { label: 'Dashboard', to: '/dashboard' },
          { label: 'Plan' },
          { label: 'What-if simulator' },
        ]}
      />
      <PageHeader
        icon="tune"
        title="What-If Decision Simulator"
        subtitle="Explore hypothetical gross and estimated net proceeds using verified historical prices, optional AI forecasts, and your own entered costs."
        badge={<PreviewBadge>Preview — live data connected</PreviewBadge>}
      />

      <InfoBanner icon="info">
        All results are <strong>hypothetical estimates — never guaranteed returns</strong>. Observed
        prices are delayed historical reports (not live bids). Distances, transport rates, market
        fees, capacity, and arrival quantities are <strong>never invented or pre-filled</strong>.
      </InfoBanner>

      {/* 1. Commodity & Mandi Selection */}
      <Card aria-labelledby="sim-select-heading" className="flex flex-col gap-space-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="sim-select-heading" className="font-headline-sm text-headline-sm font-extrabold">
            1. Choose crop and mandi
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
              setScenarioId('observed');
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
              setMarketEdit('');
              setScenarioId('observed');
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
              setMarketEdit('');
              setScenarioId('observed');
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
          <RegistrySelect
            label="Mandi"
            placeholder={
              directory.status === 'loading'
                ? 'Loading mandis…'
                : directory.status === 'error'
                  ? 'Mandis unavailable'
                  : marketOptions.length > 0
                    ? 'Select a mandi'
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
            value={marketId}
            onChange={(val) => {
              setMarketEdit(val);
              setScenarioId('observed');
            }}
          />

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
                    const active = m.id === marketId;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setMarketEdit(m.id);
                          setScenarioId('observed');
                        }}
                        className={`min-h-[36px] rounded-lg px-2.5 py-1.5 font-label-xs text-label-xs font-semibold transition-colors ${
                          active
                            ? 'bg-primary text-on-primary'
                            : 'bg-surface-container-lowest text-on-surface shadow-sm hover:bg-primary/10'
                        }`}
                      >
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
                forecasts are currently enabled for Potato, Onion and Wheat.
              </p>
            </div>
          )}
        </div>
      </Card>

      {/* 2. Baseline Status + Scenario Picker + Inputs */}
      <div className="grid grid-cols-1 gap-space-md lg:grid-cols-12">
        <div className="flex flex-col gap-space-md lg:col-span-6">
          <Card aria-labelledby="sim-baseline-heading" className="flex flex-col gap-3">
            <h2
              id="sim-baseline-heading"
              className="font-headline-sm text-headline-sm font-extrabold"
            >
              2. Price source &amp; scenario
            </h2>

            {!marketId ? (
              <EmptyState
                icon="storefront"
                title="Select a mandi"
                message="Pick a mandi above to load its latest verified historical daily median price."
              />
            ) : forecastQuery.status === 'loading' ? (
              <div aria-busy="true" aria-label="Loading observed price and forecast eligibility">
                <SkeletonCard lines={4} />
              </div>
            ) : forecastQuery.status === 'error' ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-error-container/40 px-3 py-2 font-label-sm text-label-sm text-on-error-container"
              >
                <span>{forecastQuery.reason || 'Could not load price data for this mandi.'}</span>
                {forecastQuery.retry ? (
                  <button
                    type="button"
                    onClick={() => forecastQuery.retry?.()}
                    className="min-h-[36px] rounded-lg bg-surface-container-lowest px-3 font-label-xs text-label-xs font-bold text-on-surface shadow-sm"
                  >
                    Retry
                  </button>
                ) : null}
              </div>
            ) : observedPricePerQtl === null ? (
              <EmptyState
                icon="event_busy"
                title="No observed baseline price"
                message="This mandi has no valid historical observations for the selected crop, so no simulation baseline can be computed."
              />
            ) : (
              <div className="flex flex-col gap-3">
                <div className="rounded-xl bg-surface-container-low p-space-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-primary/15 px-2.5 py-0.5 font-label-xs text-label-xs font-extrabold uppercase tracking-wider text-primary">
                      Historical observed
                    </span>
                    <span className="font-label-xs text-label-xs text-on-surface-variant">
                      Latest day: {formatDate(latestActual.observed_date)}
                    </span>
                    {latestActual.quote_count ? (
                      <span className="font-label-xs text-label-xs text-on-surface-variant">
                        · {latestActual.quote_count}{' '}
                        {latestActual.quote_count === 1 ? 'quote' : 'quotes'}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-2">
                    <span className="font-headline-md text-headline-md font-extrabold text-on-surface">
                      {formatInr2(observedPricePerQtl)}
                    </span>
                    <span className="font-label-xs text-label-xs text-on-surface-variant">
                      INR/quintal daily median (not live)
                    </span>
                  </div>
                  {isStaleObserved ? (
                    <div
                      role="status"
                      className="mt-2 flex items-start gap-2 rounded-lg bg-tertiary-fixed/40 px-2.5 py-2 font-label-xs text-label-xs text-on-tertiary-fixed-variant"
                    >
                      <span className="font-bold">Older report ({observedAgeDays} days old):</span>
                      <span>
                        Latest observed price is from {formatDate(latestActual.observed_date)}.
                        Current mandi prices may differ significantly.
                      </span>
                    </div>
                  ) : null}
                  {forecastResult?.market ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <DistrictLine
                        district={forecastResult.market.district ?? null}
                        district_status={forecastResult.market.district_status ?? 'unresolved'}
                        source_district_label={forecastResult.market.source_district_label}
                      />
                      <VerificationChip
                        status={forecastResult.market.verification_status ?? 'unverified'}
                      />
                    </div>
                  ) : null}
                </div>

                {/* Scenario selector: observed vs optional AI forecast */}
                <fieldset className="flex flex-col gap-2">
                  <legend className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                    Starting price scenario
                  </legend>
                  <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2.5">
                    <span className="flex items-center gap-2 font-label-sm text-label-sm font-semibold text-on-surface">
                      <input
                        type="radio"
                        name="sim-scenario"
                        value="observed"
                        checked={effectiveScenarioId === 'observed'}
                        onChange={() => setScenarioId('observed')}
                        className="accent-primary"
                      />
                      Observed daily median ({formatDate(latestActual.observed_date)})
                    </span>
                    <span className="font-label-sm text-label-sm font-bold tabular-nums text-primary">
                      {formatInr2(observedPricePerQtl)}
                    </span>
                  </label>

                  {forecastScenarios.length > 0 ? (
                    <div className="flex flex-col gap-2 rounded-xl bg-tertiary-fixed/25 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="rounded-full bg-tertiary-fixed px-2.5 py-0.5 font-label-xs text-label-xs font-extrabold uppercase tracking-wider text-on-tertiary-fixed-variant">
                          AI estimate — not guaranteed
                        </span>
                        <span className="font-label-xs text-label-xs text-on-surface-variant">
                          Cutoff {formatDate(forecastResult.forecast.cutoff_date)}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                        {forecastScenarios.map((sc) => (
                          <label
                            key={sc.id}
                            className={`flex cursor-pointer flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                              effectiveScenarioId === sc.id
                                ? 'border-primary bg-primary/10'
                                : 'border-outline-variant/30 bg-surface-container-lowest'
                            }`}
                          >
                            <span className="flex items-center gap-1.5 font-label-xs text-label-xs font-bold text-on-surface">
                              <input
                                type="radio"
                                name="sim-scenario"
                                value={sc.id}
                                checked={effectiveScenarioId === sc.id}
                                onChange={() => setScenarioId(sc.id)}
                                className="accent-primary"
                              />
                              {sc.label}
                            </span>
                            <span className="font-label-md text-label-md font-extrabold tabular-nums text-on-surface">
                              {formatWholeRupees(sc.pricePerQtl)}
                            </span>
                            <span className="font-label-xs text-label-xs text-on-surface-variant">
                              80% band {formatWholeRupees(sc.lowerPrice)} –{' '}
                              {formatWholeRupees(sc.upperPrice)}
                            </span>
                          </label>
                        ))}
                      </div>
                      <Link
                        to={`/forecast?commodity_id=${commodityId}&market_id=${marketId}`}
                        className="font-label-xs text-label-xs font-semibold text-primary underline"
                      >
                        Open full AI forecast &amp; historical error band
                      </Link>
                    </div>
                  ) : (
                    <p className="font-label-xs text-label-xs text-on-surface-variant">
                      {forecastSupported
                        ? 'AI forecast scenarios are unavailable for this mandi (does not meet continuity/backtest thresholds). Observed prices remain usable above.'
                        : 'AI forecasts are not enabled for this crop. Only observed prices are used.'}
                    </p>
                  )}
                </fieldset>
              </div>
            )}
          </Card>

          <Card aria-labelledby="sim-inputs-heading" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="sim-inputs-heading"
                className="font-headline-sm text-headline-sm font-extrabold"
              >
                3. Hypothetical assumptions
              </h2>
              <span className="rounded-full bg-surface-container-high px-2.5 py-0.5 font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                Hypothetical user assumption
              </span>
            </div>

            <label className="flex flex-col gap-1 font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
              Harvest quantity (quintals)
              <input
                type="number"
                inputMode="decimal"
                min="0.01"
                step="any"
                placeholder="e.g. 25"
                value={quantityText}
                onChange={(e) => setQuantityText(e.target.value)}
                className="min-h-[44px] w-full rounded-xl bg-surface-container-lowest px-3 font-label-md text-label-md font-normal text-on-surface shadow-sm"
              />
            </label>
            {simulation.fieldErrors.quantity && quantityText.trim() !== '' ? (
              <p role="alert" className="font-label-xs text-label-xs font-semibold text-error">
                {simulation.fieldErrors.quantity}
              </p>
            ) : null}

            <div className="flex flex-col gap-1">
              <span className="font-label-xs text-label-xs font-semibold text-on-surface-variant">
                Optional costs in INR/quintal (blank by default — your estimate, not verified market
                charges)
              </span>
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
                    value={transportText}
                    onChange={(e) => setTransportText(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl bg-surface-container-lowest px-3 font-label-sm text-label-sm text-on-surface shadow-sm"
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
                    value={handlingText}
                    onChange={(e) => setHandlingText(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl bg-surface-container-lowest px-3 font-label-sm text-label-sm text-on-surface shadow-sm"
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
                    value={otherFeesText}
                    onChange={(e) => setOtherFeesText(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl bg-surface-container-lowest px-3 font-label-sm text-label-sm text-on-surface shadow-sm"
                  />
                </label>
              </div>
              {simulation.fieldErrors.transport ? (
                <p role="alert" className="font-label-xs text-label-xs font-semibold text-error">
                  {simulation.fieldErrors.transport}
                </p>
              ) : null}
              {simulation.fieldErrors.handling ? (
                <p role="alert" className="font-label-xs text-label-xs font-semibold text-error">
                  {simulation.fieldErrors.handling}
                </p>
              ) : null}
              {simulation.fieldErrors.otherFees ? (
                <p role="alert" className="font-label-xs text-label-xs font-semibold text-error">
                  {simulation.fieldErrors.otherFees}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-3 pt-1">
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="sim-price-shift"
                    className="font-label-sm text-label-sm font-bold text-on-surface"
                  >
                    Hypothetical price shift
                  </label>
                  <output
                    htmlFor="sim-price-shift"
                    className="rounded-lg bg-surface-container-high px-2 py-0.5 font-label-sm text-label-sm font-bold tabular-nums"
                  >
                    {formatSignedPct(priceShiftPct)}
                  </output>
                </div>
                <input
                  id="sim-price-shift"
                  type="range"
                  min={MIN_PRICE_SHIFT_PCT}
                  max={MAX_PRICE_SHIFT_PCT}
                  step="1"
                  value={priceShiftPct}
                  onChange={(e) => setPriceShiftPct(Number(e.target.value))}
                  className="h-2 w-full cursor-pointer accent-primary"
                />
                <div className="flex justify-between font-label-xs text-label-xs text-on-surface-variant">
                  <span>{MIN_PRICE_SHIFT_PCT}%</span>
                  <span>0%</span>
                  <span>+{MAX_PRICE_SHIFT_PCT}%</span>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="sim-storage-loss"
                    className="font-label-sm text-label-sm font-bold text-on-surface"
                  >
                    Hypothetical storage loss
                  </label>
                  <output
                    htmlFor="sim-storage-loss"
                    className="rounded-lg bg-surface-container-high px-2 py-0.5 font-label-sm text-label-sm font-bold tabular-nums"
                  >
                    {storageLossPct}%
                  </output>
                </div>
                <input
                  id="sim-storage-loss"
                  type="range"
                  min={MIN_STORAGE_LOSS_PCT}
                  max={MAX_STORAGE_LOSS_PCT}
                  step="0.5"
                  value={storageLossPct}
                  onChange={(e) => setStorageLossPct(Number(e.target.value))}
                  className="h-2 w-full cursor-pointer accent-primary"
                />
                <div className="flex justify-between font-label-xs text-label-xs text-on-surface-variant">
                  <span>0% (no loss)</span>
                  <span>{MAX_STORAGE_LOSS_PCT}% max</span>
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={!hasHypotheticals && effectiveScenarioId === 'observed'}
                onClick={resetHypotheticals}
                className="min-h-[40px] rounded-xl bg-surface-container-high px-4 font-label-sm text-label-sm font-bold text-on-surface disabled:cursor-not-allowed disabled:opacity-50"
              >
                Reset assumptions
              </button>
            </div>
          </Card>
        </div>

        {/* 4. Transparent Results Breakdown */}
        <div className="flex flex-col gap-space-md lg:col-span-6">
          <Card aria-labelledby="sim-results-heading" className="flex flex-col gap-space-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="sim-results-heading"
                className="font-headline-sm text-headline-sm font-extrabold"
              >
                Estimated outcome (hypothetical)
              </h2>
              <span className="rounded-full bg-surface-container-high px-2.5 py-0.5 font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                Not guaranteed
              </span>
            </div>

            {simulation.missingBaseline ? (
              <EmptyState
                icon="analytics"
                title="Waiting for baseline price"
                message="Select a mandi with a valid historical observed price to calculate hypothetical proceeds."
              />
            ) : !simulation.ok || !simulation.result ? (
              <EmptyState
                icon="edit_note"
                title="Enter your quantity"
                message={
                  quantityText.trim() === ''
                    ? 'Enter your harvest quantity in quintals to see estimated gross revenue, costs, and net proceeds.'
                    : (simulation.errors[0] ?? 'Fix the highlighted input errors to calculate.')
                }
              />
            ) : (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-space-xs sm:grid-cols-2">
                  <div className="rounded-xl bg-primary/10 p-space-sm">
                    <p className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-primary">
                      Estimated net proceeds
                    </p>
                    <p className="mt-1 font-headline-lg text-headline-lg font-extrabold tabular-nums text-primary">
                      {formatWholeRupees(simulation.result.estimatedNetProceedsInr)}
                    </p>
                    <p className="font-label-xs text-label-xs text-on-surface-variant">
                      {formatInr2(simulation.result.estimatedNetPerQtlInr)} / entered qtl
                    </p>
                  </div>

                  <div className="rounded-xl bg-surface-container-low p-space-sm">
                    <p className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                      vs observed baseline
                    </p>
                    <p className="mt-1 font-headline-lg text-headline-lg font-extrabold tabular-nums text-on-surface">
                      {simulation.result.deltaFromBaselineInr !== null
                        ? formatSignedInr(simulation.result.deltaFromBaselineInr)
                        : '—'}
                    </p>
                    <p className="font-label-xs text-label-xs text-on-surface-variant">
                      {simulation.result.deltaFromBaselinePct !== null
                        ? `${formatSignedPct(simulation.result.deltaFromBaselinePct)} vs observed gross (${formatWholeRupees(simulation.result.baselineGrossRevenueInr ?? 0)})`
                        : 'No observed baseline comparison'}
                    </p>
                  </div>
                </div>

                <dl className="divide-y divide-outline-variant/25 rounded-xl bg-surface-container-low px-space-sm text-label-sm">
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="text-on-surface-variant">Entered harvest quantity</dt>
                    <dd className="shrink-0 whitespace-nowrap font-bold tabular-nums">
                      {formatQtl(simulation.result.quantityQtl)}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="text-on-surface-variant">
                      Effective sellable quantity
                      {simulation.result.lostQuantityQtl > 0
                        ? ` (−${formatQtl(simulation.result.lostQuantityQtl)} hypothetical loss)`
                        : ''}
                    </dt>
                    <dd className="shrink-0 whitespace-nowrap font-bold tabular-nums">
                      {formatQtl(simulation.result.effectiveQuantityQtl)}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="text-on-surface-variant">
                      Scenario price used
                      {priceShiftPct !== 0
                        ? ` (after ${formatSignedPct(priceShiftPct)} shift)`
                        : ''}
                    </dt>
                    <dd className="shrink-0 whitespace-nowrap font-bold tabular-nums">
                      {formatInr2(simulation.result.effectivePricePerQtl)} / qtl
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="text-on-surface-variant">Gross revenue (sellable qty)</dt>
                    <dd className="shrink-0 whitespace-nowrap font-bold tabular-nums">
                      {formatWholeRupees(simulation.result.grossRevenueInr)}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="text-on-surface-variant">Transport cost (entered)</dt>
                    <dd className="shrink-0 whitespace-nowrap tabular-nums">
                      −{formatWholeRupees(simulation.result.costs.transportCostInr)}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="text-on-surface-variant">Handling cost (entered)</dt>
                    <dd className="shrink-0 whitespace-nowrap tabular-nums">
                      −{formatWholeRupees(simulation.result.costs.handlingCostInr)}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="text-on-surface-variant">Other fees (entered)</dt>
                    <dd className="shrink-0 whitespace-nowrap tabular-nums">
                      −{formatWholeRupees(simulation.result.costs.otherFeesCostInr)}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3 py-2.5 font-extrabold text-on-surface">
                    <dt>Total entered costs</dt>
                    <dd className="shrink-0 whitespace-nowrap tabular-nums">
                      −{formatWholeRupees(simulation.result.costs.totalCostsInr)}
                    </dd>
                  </div>
                </dl>

                <div className="rounded-xl bg-tertiary-fixed/25 px-3 py-2 font-label-xs text-label-xs text-on-surface-variant">
                  <strong>Active source tag:</strong>{' '}
                  {activeForecastScenario
                    ? `AI ESTIMATE — NOT GUARANTEED (${activeForecastScenario.label}, cutoff ${formatDate(activeForecastScenario.cutoffDate)}, 80% band ${formatWholeRupees(activeForecastScenario.lowerPrice)} – ${formatWholeRupees(activeForecastScenario.upperPrice)})`
                    : `HISTORICAL OBSERVED (${formatDate(latestActual.observed_date)} daily median, not live)`}
                  {hasHypotheticals ? ' + HYPOTHETICAL USER ASSUMPTION.' : '.'} Per-quintal costs
                  apply to the full entered harvest quantity (
                  {formatQtl(simulation.result.quantityQtl)}
                  ).
                </div>
              </div>
            )}
          </Card>

          <Disclosure title="Assumptions & disclosures" icon="rule">
            <ul className="list-disc space-y-1.5 pl-5 font-label-sm text-label-sm text-on-surface-variant">
              <li>
                <strong>HISTORICAL OBSERVED:</strong> Causal daily median modal price from delayed
                government mandi reports (assumed INR/quintal). Never a live bid.
              </li>
              <li>
                <strong>AI ESTIMATE — NOT GUARANTEED:</strong> Available for backtest-eligible
                Potato, Onion and Wheat mandis only, anchored to each mandi&apos;s own cutoff date
                with an 80% historical error band.
              </li>
              <li>
                <strong>HYPOTHETICAL USER ASSUMPTION:</strong> Quantity, transport, handling, other
                fees, price shift (−20% to +20%), and storage loss (0% to 10%) are entered solely by
                you. FASALYTICS never invents distances, freight rates, fees, capacity, or arrival
                quantities.
              </li>
            </ul>
          </Disclosure>

          <UnavailableAction
            icon="hub"
            reason="Multi-mandi optimization requires verified transport rates and capacity data."
          >
            Run full multi-mandi optimization
          </UnavailableAction>
        </div>
      </div>
    </div>
  );
}
