import { Link } from 'react-router-dom';
import { DataState } from '../ui/DataState';
import { Card, SkeletonCard } from '../ui/primitives';
import { formatCount, formatDate, formatMonth } from '../../services/agri/format';
import { FreshnessBadge } from './historical';

/**
 * Plain-language summary of available historical datasets, geographic scope, date spans, and what
 * is not yet available. Driven purely by existing `/api/v1/coverage`, `/api/v1/commodities`, and
 * optional `/api/v1/states` responses.
 *
 * @param {{
 *   coverageState: { status: import('../../services/agri').DataStatus, data: any, reason: string, retry?: () => void },
 *   statesState?: { status: import('../../services/agri').DataStatus, data: any },
 *   mandiCommodities?: Array<{ id: string, name: string }>,
 * }} props
 */
export function CoverageOverview({ coverageState, statesState, mandiCommodities = [] }) {
  const stateItems = statesState?.status === 'ready' ? statesState.data.items : null;
  const stateCount = stateItems ? stateItems.filter((s) => s.kind === 'state').length : null;
  const utCount = stateItems ? stateItems.filter((s) => s.kind !== 'state').length : null;
  const mandiNames = mandiCommodities.map((c) => c.name).join(', ');

  return (
    <Card aria-labelledby="coverage-overview-heading" className="flex flex-col gap-space-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2
            id="coverage-overview-heading"
            className="font-headline-sm text-headline-sm font-extrabold"
          >
            Available agricultural market data &amp; coverage
          </h2>
          <p className="font-label-xs text-label-xs text-on-surface-variant">
            What datasets exist in FASALYTICS today, how far back records run, and what remains
            unavailable.
          </p>
        </div>
        <FreshnessBadge
          freshness={coverageState.data?.coverage?.freshness}
          fallback="Historical files · not live"
        />
      </div>

      <DataState
        state={{
          status: coverageState.status,
          data: coverageState.data?.coverage ?? null,
          reason: coverageState.reason,
          needs: '',
          retry: coverageState.retry,
        }}
        icon="inventory_2"
        skeleton={
          <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2 lg:grid-cols-4">
            <SkeletonCard lines={2} />
            <SkeletonCard lines={2} />
            <SkeletonCard lines={2} />
            <SkeletonCard lines={2} />
          </div>
        }
      >
        {(cov) => {
          const g = cov.granularities;
          const reg = cov.registry;
          const geo = cov.geography;
          return (
            <div className="flex flex-col gap-space-sm">
              <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2 lg:grid-cols-4">
                <article className="flex flex-col gap-1 rounded-xl bg-surface-container-low p-space-sm">
                  <p className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                    Mandi-level daily
                  </p>
                  <p className="font-metric-md text-metric-md font-extrabold text-primary">
                    {formatCount(g.mandi_daily.observations)} rows
                  </p>
                  <p className="font-label-xs text-label-xs font-semibold text-on-surface">
                    {formatDate(g.mandi_daily.first_date)} to {formatDate(g.mandi_daily.last_date)}
                  </p>
                  <p className="font-label-xs text-label-xs text-on-surface-variant">
                    {formatCount(g.mandi_daily.commodities)} commodities
                    {mandiNames ? ` (${mandiNames})` : ''} across{' '}
                    {formatCount(g.mandi_daily.markets)} mandis in{' '}
                    {formatCount(g.mandi_daily.states)} states/UTs. Units: INR/quintal (assumed from
                    documentation).
                    {cov.freshness?.has_verified_api_updates
                      ? ` Archive ends ${formatDate(cov.freshness.historical_last_date)}; OGD API updates reach ${formatDate(cov.freshness.api_last_date)}.`
                      : ''}
                  </p>
                </article>

                <article className="flex flex-col gap-1 rounded-xl bg-surface-container-low p-space-sm">
                  <p className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                    State-level daily (separate)
                  </p>
                  <p className="font-metric-md text-metric-md font-extrabold text-on-surface">
                    {formatCount(g.state_daily.observations)} rows
                  </p>
                  <p className="font-label-xs text-label-xs font-semibold text-on-surface">
                    {formatDate(g.state_daily.first_date)} to {formatDate(g.state_daily.last_date)}
                  </p>
                  <p className="font-label-xs text-label-xs text-on-surface-variant">
                    {formatCount(g.state_daily.commodities)} of {formatCount(reg.commodities)}{' '}
                    commodities across {formatCount(g.state_daily.states)} states/UTs. Source-stated
                    mixed units; kept separate from mandi prices.
                  </p>
                </article>

                <article className="flex flex-col gap-1 rounded-xl bg-surface-container-low p-space-sm">
                  <p className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                    National &amp; WPI series
                  </p>
                  <p className="font-metric-md text-metric-md font-extrabold text-on-surface">
                    {formatCount(
                      g.national_monthly.observations + g.wpi_monthly_index.observations,
                    )}{' '}
                    rows
                  </p>
                  <p className="font-label-xs text-label-xs font-semibold text-on-surface">
                    National:{' '}
                    {g.national_monthly.first_month
                      ? `${formatMonth(g.national_monthly.first_month)} – ${formatMonth(g.national_monthly.last_month)}`
                      : 'none'}
                  </p>
                  <p className="font-label-xs text-label-xs text-on-surface-variant">
                    National monthly ({formatCount(g.national_monthly.observations)} rows,{' '}
                    {formatCount(g.national_monthly.commodities)} commodities) and WPI monthly index
                    ({formatCount(g.wpi_monthly_index.observations)} dimensionless rows across{' '}
                    {formatCount(g.wpi_monthly_index.series)} series
                    {g.wpi_monthly_index.first_month
                      ? `, ${formatMonth(g.wpi_monthly_index.first_month)} – ${formatMonth(g.wpi_monthly_index.last_month)}`
                      : ''}
                    ).
                  </p>
                </article>

                <article className="flex flex-col gap-1 rounded-xl bg-surface-container-low p-space-sm">
                  <p className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant">
                    States, districts &amp; mandis
                  </p>
                  <p className="font-metric-md text-metric-md font-extrabold text-on-surface">
                    {formatCount(reg.states)} states &amp; UTs
                  </p>
                  <p className="font-label-xs text-label-xs font-semibold text-on-surface">
                    {formatCount(reg.districts)} districts · {formatCount(reg.markets)} mandis
                  </p>
                  <p className="font-label-xs text-label-xs text-on-surface-variant">
                    {stateCount !== null && utCount !== null
                      ? `${formatCount(stateCount)} states, ${formatCount(utCount)} union territories. `
                      : ''}
                    All {formatCount(geo.markets_unverified)} mandis are unverified (names come from
                    archive files rather than an official market registry);{' '}
                    {formatCount(geo.markets_with_unresolved_district)} mandis (
                    {formatCount(geo.mandi_observations_in_unresolved_district_markets)}{' '}
                    observations) have unresolved districts.
                  </p>
                </article>
              </div>

              <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2 font-body-sm text-body-sm text-on-surface-variant">
                <div className="rounded-xl bg-surface-container-low p-space-sm">
                  <strong className="text-on-surface">What you can explore now:</strong> Historical
                  mandi prices for {formatCount(g.mandi_daily.commodities)} commodities (
                  {mandiNames || 'Potato, Onion, Wheat, Tomato, Rice'}), side-by-side historical
                  mandi comparison on matching commodity/unit/dates, state-level daily prices on{' '}
                  <Link to="/markets" className="font-semibold text-primary underline">
                    Explore Markets
                  </Link>
                  , and all {formatCount(reg.commodities)} commodities in the{' '}
                  <Link to="/commodities" className="font-semibold text-primary underline">
                    Commodities directory
                  </Link>
                  .
                </div>
                <div className="rounded-xl bg-surface-container-low p-space-sm">
                  <strong className="text-on-surface">Not yet available:</strong> Live mandi prices
                  (<code>is_live: false</code>), price forecasts, independently verified market
                  identities, resolution of {formatCount(geo.unresolved_district_labels)} unresolved
                  district labels
                  {geo.unresolved_state_labels > 0
                    ? ` and ${formatCount(geo.unresolved_state_labels)} unresolved state label`
                    : ''}
                  , and freight/cost arbitrage inputs.
                </div>
              </div>
            </div>
          );
        }}
      </DataState>
    </Card>
  );
}
