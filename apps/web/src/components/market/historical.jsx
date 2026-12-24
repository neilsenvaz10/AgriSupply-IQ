import { useId, useState } from 'react';
import { MaterialIcon } from '../ui/MaterialIcon';
import {
  describeFreshness,
  describePrice,
  formatCount,
  formatDate,
  formatRupees,
} from '../../services/agri/format';
import { MAX_RANGE_DAYS, spanDays } from '../../services/agri/historical';

/**
 * Presentational pieces for historical market records. They use the existing Stitch tokens and
 * pill/card shapes, and render exactly what the API returned: labels, units, verification status
 * and geographic uncertainty are shown, never hidden or improved.
 */

/** Pill stating that data is a historical snapshot. Same shape as the "UI preview" pill. */
export function HistoricalBadge({ children = 'Historical data · not live' }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-secondary-container px-2.5 py-1 font-label-xs text-label-xs font-bold uppercase tracking-wide text-on-secondary-container">
      <MaterialIcon name="history" className="text-[14px]" />
      {children}
    </span>
  );
}

/**
 * Pill distinguishing historical-archive-only vs stale API cache vs recent OGD daily updates,
 * never claiming unverified or delayed records are live market prices.
 *
 * @param {{ freshness?: { tier?: string, api_last_date?: string | null, last_api_import_at?: string | null } | null, fallback?: string }} props
 */
export function FreshnessBadge({ freshness, fallback = 'Historical files · not live' }) {
  if (!freshness || freshness.tier === 'historical_archive_only') {
    return <HistoricalBadge>{fallback}</HistoricalBadge>;
  }
  if (freshness.tier === 'fresh_api_updates') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-primary-fixed px-2.5 py-1 font-label-xs text-label-xs font-bold uppercase tracking-wide text-on-primary-fixed">
        <MaterialIcon name="sync" className="text-[14px]" />
        OGD daily updates · latest {formatDate(freshness.api_last_date)} · not live
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-tertiary-fixed px-2.5 py-1 font-label-xs text-label-xs font-bold uppercase tracking-wide text-on-tertiary-fixed-variant">
      <MaterialIcon name="schedule" className="text-[14px]" />
      Stale OGD cache · latest {formatDate(freshness.api_last_date)} · not live
    </span>
  );
}

/** Small neutral chip. */
export function Chip({ icon = '', children, tone = 'neutral' }) {
  const tones = {
    neutral: 'bg-surface-container-high text-on-surface-variant',
    caution: 'bg-tertiary-fixed text-on-tertiary-fixed-variant',
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-label-xs text-label-xs font-semibold ${tones[tone]}`}
    >
      {icon ? <MaterialIcon name={icon} className="text-[13px]" /> : null}
      {children}
    </span>
  );
}

/** Market verification status exactly as the API states it (today: always "unverified"). */
export function VerificationChip({ status }) {
  const verified = status === 'verified';
  return (
    <Chip icon={verified ? 'verified' : 'help'} tone={verified ? 'neutral' : 'caution'}>
      {verified ? 'Verified market' : 'Unverified market'}
    </Chip>
  );
}

/**
 * District line for a market: the resolved district, or the unresolved label exactly as the source
 * file wrote it.
 *
 * @param {{ district: { name: string } | null, district_status: string, source_district_label?: string | null }} props
 */
export function DistrictLine({ district, district_status, source_district_label = null }) {
  if (district && district_status === 'resolved') {
    return <span>District: {district.name}</span>;
  }
  return (
    <span>
      District not resolved
      {source_district_label ? <> · source label “{source_district_label}”</> : null}
    </span>
  );
}

/** Flags a state mapping that is provisional, and shows the label the source used. */
export function StateMappingNote({ state, sourceLabel }) {
  const provisional = state.mapping_status === 'provisional';
  const differs =
    sourceLabel && sourceLabel.trim().toLowerCase() !== String(state.name).trim().toLowerCase();
  if (!provisional && !differs) return null;
  return (
    <Chip icon={provisional ? 'rule' : 'label'} tone={provisional ? 'caution' : 'neutral'}>
      {provisional ? 'Provisional state mapping' : 'Source label'}: “{sourceLabel}”
    </Chip>
  );
}

/**
 * One historical mandi observation (card). Shows the original unit and whether that unit is an
 * assumption, the observation date, the market identity with its verification status and the
 * source.
 *
 * @param {{ row: any }} props
 */
export function MandiObservationCard({ row }) {
  const price = describePrice(row);
  return (
    <article className="flex flex-col gap-2 rounded-2xl bg-surface-container-lowest p-space-sm shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-52">
          <h3 className="break-words font-label-md text-label-md font-bold text-on-surface">
            {row.market.name}
          </h3>
          <p className="font-label-xs text-label-xs text-on-surface-variant">
            {row.commodity.name}
            {row.variety?.label ? ` · ${row.variety.label}` : ''}
            {row.grade ? ` · grade ${row.grade}` : ''}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-metric-md text-metric-md font-bold text-on-surface">{price.amount}</p>
          <p className="font-label-xs text-label-xs text-on-surface-variant">
            modal price {price.unit}
            {price.assumed ? ' (unit assumed)' : ''}
          </p>
        </div>
      </div>
      <p className="font-label-xs text-label-xs text-on-surface-variant">
        Min {formatRupees(row.min_price)} · Max {formatRupees(row.max_price)} · Observed{' '}
        <time dateTime={row.observed_date}>{formatDate(row.observed_date)}</time>
      </p>
      <div className="flex flex-wrap items-center gap-1.5 font-label-xs text-label-xs text-on-surface-variant">
        <VerificationChip status={row.market.verification_status} />
        <StateMappingNote state={row.state} sourceLabel={row.source_labels.state} />
        <span>
          {row.state.name} ·{' '}
          <DistrictLine
            district={row.district}
            district_status={row.market.district_status}
            source_district_label={
              row.market.district_status === 'unresolved' ? row.source_labels.district : null
            }
          />
        </span>
      </div>
      <p className="font-label-xs text-label-xs text-outline">
        Source: {row.provenance.source_code} ·{' '}
        {row.provenance.is_historical_snapshot === false ? 'batch' : 'file'} row{' '}
        {row.provenance.source_row_number} ·{' '}
        {row.provenance.is_historical_snapshot === false
          ? 'official government API daily batch, not a live price'
          : 'historical record, not a live price'}
      </p>
    </article>
  );
}

/**
 * "Load more" control for a cursor-paginated list, with the loaded count and a retryable error.
 *
 * @param {{ pager: { items: unknown[], pagination: { has_more: boolean } | null, loadingMore: boolean, moreError: string, loadMore: () => void }, noun: string, align?: 'center' | 'start' }} props
 */
export function LoadMore({ pager, noun, align = 'center' }) {
  const more = pager.pagination?.has_more === true;
  return (
    <div className={`flex flex-col gap-1 ${align === 'start' ? 'items-start' : 'items-center'}`}>
      <p className="font-label-xs text-label-xs text-on-surface-variant" aria-live="polite">
        Showing {pager.items.length} {noun}
        {more ? ' so far; more are available' : ': all that match'}
      </p>
      {pager.moreError ? (
        <p role="alert" className="font-label-xs text-label-xs text-error">
          {pager.moreError}
        </p>
      ) : null}
      {more ? (
        <button
          type="button"
          onClick={pager.loadMore}
          disabled={pager.loadingMore}
          className="min-h-[44px] rounded-xl bg-surface-container-high px-space-lg font-label-md text-label-md font-bold text-on-surface disabled:opacity-60"
        >
          {pager.loadingMore ? 'Loading…' : `Load more ${noun}`}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Plots historical observations as given: one point per observation, joined in date order. No
 * smoothing, no trend line, no change figure, no projection.
 *
 * @param {{ points: Array<{ id: string, date: string, value: number }>, unitLabel: string }} props
 */
export function PriceSeriesChart({ points, unitLabel }) {
  const [selectedId, setSelectedId] = useState(/** @type {() => string | null} */ (() => null));
  if (points.length === 0) return null;
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const t0 = Date.parse(`${sorted[0].date}T00:00:00Z`);
  const t1 = Date.parse(`${sorted[sorted.length - 1].date}T00:00:00Z`);
  const values = sorted.map((p) => p.value);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const mid = (lo + hi) / 2;
  const x = (date) =>
    t1 === t0 ? 390 : 72 + ((Date.parse(`${date}T00:00:00Z`) - t0) / (t1 - t0)) * 634;
  const y = (v) => (hi === lo ? 80 : 144 - ((v - lo) / (hi - lo)) * 128);
  const path = sorted
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.date).toFixed(1)} ${y(p.value).toFixed(1)}`)
    .join(' ');
  const activePoint = sorted.find((p) => p.id === selectedId) ?? null;
  const ticks = [
    [16, formatRupees(Math.round(hi))],
    [80, formatRupees(Math.round(mid))],
    [144, formatRupees(Math.round(lo))],
  ];
  return (
    <figure className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 font-label-xs text-label-xs text-on-surface-variant">
        {activePoint ? (
          <span className="font-bold text-primary">
            Observed {formatDate(activePoint.date)}: {formatRupees(activePoint.value)}
          </span>
        ) : (
          <span>Hover or tap any dot on the chart to see that day’s exact modal price.</span>
        )}
        {activePoint ? (
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="font-semibold text-on-surface-variant underline"
          >
            Clear point
          </button>
        ) : null}
      </div>
      <div
        className="relative w-full rounded-xl bg-surface-container-low px-2 py-2"
        role="img"
        aria-label={`Historical modal prices, ${sorted.length} observations from ${formatDate(sorted[0].date)} to ${formatDate(sorted[sorted.length - 1].date)}, between ${formatRupees(lo)} and ${formatRupees(hi)} ${unitLabel}`}
      >
        <svg className="block h-auto max-h-48 w-full" viewBox="0 0 720 160" aria-hidden="true">
          {ticks.map(([gy, label]) => (
            <g key={gy}>
              <text
                x="62"
                y={Number(gy) + 4}
                textAnchor="end"
                fill="#5f665f"
                fontSize="11"
                fontWeight="600"
              >
                {label}
              </text>
              <line
                x1="72"
                x2="706"
                y1={gy}
                y2={gy}
                stroke="#e1e3e1"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
            </g>
          ))}
          {sorted.length > 1 ? (
            <path d={path} fill="none" stroke="#004c22" strokeWidth="2.5" />
          ) : null}
          {sorted.map((p) => {
            const active = activePoint?.id === p.id;
            return (
              <circle
                key={p.id}
                cx={x(p.date)}
                cy={y(p.value)}
                r={active ? '5.5' : '3.5'}
                fill={active ? '#b05600' : '#004c22'}
                className="cursor-pointer"
                onMouseEnter={() => setSelectedId(p.id)}
                onClick={() => setSelectedId(p.id)}
              >
                <title>{`${formatDate(p.date)}: ${formatRupees(p.value)}`}</title>
              </circle>
            );
          })}
        </svg>
      </div>
      <figcaption className="flex flex-col gap-1 font-label-xs text-label-xs text-on-surface-variant sm:flex-row sm:items-center sm:justify-between">
        <div className="flex justify-between gap-2 sm:contents">
          <span className="whitespace-nowrap">{formatDate(sorted[0].date)}</span>
          <span className="whitespace-nowrap sm:order-last">
            {formatDate(sorted[sorted.length - 1].date)}
          </span>
        </div>
        <span className="sm:text-center">
          {formatRupees(lo)} to {formatRupees(hi)} {unitLabel}
        </span>
      </figcaption>
    </figure>
  );
}

/**
 * One historical STATE-level observation: a price and arrival for a state as a whole. It is shown
 * with its own label so it can never be mistaken for a mandi price. Units are shown exactly as the
 * source stated them (the original label and the unit code); arrivals are never converted, and
 * count units (bundle, nos, unit) carry an explicit "not convertible to weight" note.
 *
 * @param {{ row: any }} props
 */
export function StateObservationCard({ row }) {
  const countUnit = row.price_unit_dimension === 'count' || row.arrival_unit_dimension === 'count';
  return (
    <article className="flex flex-col gap-2 rounded-2xl bg-surface-container-lowest p-space-sm shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-40">
          <h3 className="break-words font-label-md text-label-md font-bold text-on-surface">
            {row.commodity.name}
          </h3>
          <p className="font-label-xs text-label-xs text-on-surface-variant">
            {row.state.name} (state as a whole)
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-metric-md text-metric-md font-bold text-on-surface">
            {formatRupees(row.modal_price)}
          </p>
          <p className="font-label-xs text-label-xs text-on-surface-variant">
            modal price per {row.price_unit}
            {row.source_price_unit_label ? ` (source unit “${row.source_price_unit_label}”)` : ''}
          </p>
        </div>
      </div>
      <p className="font-label-xs text-label-xs text-on-surface-variant">
        {row.arrival_quantity === null || row.arrival_quantity === undefined
          ? 'Arrival: not reported'
          : `Arrival: ${formatCount(row.arrival_quantity)} ${row.source_arrival_unit_label ?? row.arrival_unit} (original unit, not converted)`}
        {' · '}Observed <time dateTime={row.observed_date}>{formatDate(row.observed_date)}</time>
      </p>
      <div className="flex flex-wrap items-center gap-1.5 font-label-xs text-label-xs text-on-surface-variant">
        <Chip icon="public">State-level observation · not a mandi price</Chip>
        <StateMappingNote state={row.state} sourceLabel={row.source_labels.state} />
        {countUnit ? (
          <Chip icon="straighten" tone="caution">
            Count unit · not convertible to weight
          </Chip>
        ) : null}
      </div>
      <p className="font-label-xs text-label-xs text-outline">
        Source: {row.provenance.source_code}
        {row.source_labels.report ? ` · report “${row.source_labels.report}”` : ''} · historical
        record, not a live price
      </p>
    </article>
  );
}

/**
 * Date window controls for the observation lists. The window is capped at one year, like the API.
 * "Latest day only" narrows the window to the latest available day (`latestDay`); it lists only the
 * rows observed on that date. It is not live data and not a ranking.
 *
 * @param {{ from: string, to: string, onChange: (w: { from: string, to: string }) => void,
 *   minDate?: string | null, maxDate?: string | null, latestDay?: string | null,
 *   onReset?: () => void }} props
 */
export function WindowControls({
  from,
  to,
  onChange,
  minDate,
  maxDate,
  latestDay = null,
  onReset,
}) {
  const baseId = useId();
  const tooLong = from && to && spanDays(from, to) > MAX_RANGE_DAYS;
  const reversed = from && to && from > to;
  const latestOnly = Boolean(latestDay && from === latestDay && to === latestDay);
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-space-sm">
        {[
          ['From', 'from', from],
          ['To', 'to', to],
        ].map(([label, key, value]) => (
          <label
            key={key}
            htmlFor={`${baseId}-${key}`}
            className="flex flex-col gap-1 font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant"
          >
            {label}
            <input
              id={`${baseId}-${key}`}
              name={key}
              type="date"
              value={value}
              min={minDate ?? undefined}
              max={maxDate ?? undefined}
              onChange={(event) => onChange({ from, to, [key]: event.target.value })}
              className="min-h-[48px] w-full rounded-xl bg-surface-container-lowest px-3 font-label-md text-label-md normal-case text-on-surface shadow-sm"
            />
          </label>
        ))}
      </div>
      {tooLong || reversed ? (
        <p role="alert" className="font-label-xs text-label-xs text-error">
          {reversed
            ? '“From” must not be after “To”.'
            : `Choose a window of at most ${MAX_RANGE_DAYS} days.`}
        </p>
      ) : null}
      {latestDay || onReset ? (
        <div className="flex flex-wrap items-center gap-space-xs">
          {latestDay ? (
            <button
              type="button"
              aria-pressed={latestOnly}
              onClick={() => onChange({ from: latestDay, to: latestDay })}
              className={`min-h-[44px] rounded-full px-4 font-label-md text-label-md font-bold ${
                latestOnly
                  ? 'bg-primary-container text-on-primary'
                  : 'bg-surface-container-high text-on-surface-variant'
              }`}
            >
              Latest available day only ({formatDate(latestDay)})
            </button>
          ) : null}
          {onReset ? (
            <button
              type="button"
              onClick={onReset}
              className="min-h-[44px] rounded-full bg-surface-container-high px-4 font-label-md text-label-md font-bold text-on-surface-variant"
            >
              Last 90 days
            </button>
          ) : null}
        </div>
      ) : null}
      {latestOnly ? (
        <p className="font-label-xs text-label-xs text-on-surface-variant">
          Only rows observed on {formatDate(latestDay)}, the latest day in the historical files for
          this selection. It is the latest available, not live, and it is not a ranking.
        </p>
      ) : null}
    </div>
  );
}

/** Plain-language reason a daily median is not available (never invents a price). */
function describeRepUnavailable(rep) {
  switch (rep.unavailable_reason) {
    case 'screened_as_outlier':
      return 'every quote failed the plausibility screening';
    case 'mixed_units':
      return 'quotes use different price units';
    case 'unsupported_unit':
      return 'the price unit is not INR per quintal';
    default:
      return 'no valid quote';
  }
}

/**
 * One mandi's latest available historical observation of a commodity. The wording is deliberately
 * neutral: when it was last reported, how many calendar days that is before a stated reference
 * date, and that it is a historical observation. It does not call a price fresh, current or live,
 * because no freshness policy exists.
 *
 * @param {{ row: any, referenceDate: string | null }} props
 */
export function LatestObservationCard({ row, referenceDate }) {
  // The API's representative price (causal, anomaly-screened daily median over every quote of that
  // market and day) is THE price shown whenever it exists. The single raw row is only a fallback
  // for an API that does not send it, or when the day has no valid quote.
  const rep = row.representative_price ?? null;
  const useRep = rep !== null && rep.modal_price !== null && rep.modal_price !== undefined;
  const price = describePrice(useRep ? { ...row, modal_price: rep.modal_price } : row);
  const lowPrice = useRep && typeof rep.min_price === 'number' ? rep.min_price : row.min_price;
  const highPrice = useRep && typeof rep.max_price === 'number' ? rep.max_price : row.max_price;
  const freshness = describeFreshness(row.latest_observation_date, referenceDate);
  return (
    <article className="flex flex-col gap-2 rounded-2xl bg-surface-container-lowest p-space-sm shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-52">
          <h3 className="break-words font-label-md text-label-md font-bold text-on-surface">
            {row.market.name}
          </h3>
          <p className="font-label-xs text-label-xs text-on-surface-variant">
            {row.commodity.name}
            {useRep && rep.quote_count > 1
              ? ' · all varieties and grades'
              : `${row.variety?.label ? ` · ${row.variety.label}` : ''}${row.grade ? ` · grade ${row.grade}` : ''}`}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-metric-md text-metric-md font-bold text-on-surface">{price.amount}</p>
          <p className="font-label-xs text-label-xs text-on-surface-variant">
            {useRep ? 'latest daily median modal price' : 'latest available modal price'}{' '}
            {price.unit}
            {price.assumed ? ' (unit assumed)' : ''}
          </p>
        </div>
      </div>
      <p className="font-label-xs text-label-xs text-on-surface-variant">
        <time dateTime={row.latest_observation_date}>{freshness.reported}</time>
        {freshness.relative ? ` · ${freshness.relative}` : ''} · Historical observation
      </p>
      <p className="font-label-xs text-label-xs text-on-surface-variant">
        Min {formatRupees(lowPrice)} · Max {formatRupees(highPrice)} on that date
        {useRep
          ? ` · median of ${formatCount(rep.quote_count)} ${rep.quote_count === 1 ? 'quote' : 'quotes'} for this mandi on that date`
          : row.observations_on_latest_date > 1
            ? ` · ${formatCount(row.observations_on_latest_date)} rows exist for this mandi on that date; one is shown (chosen by variety label, then grade, not by price)`
            : ''}
      </p>
      {useRep && rep.high_intraday_dispersion ? (
        <div>
          <Chip icon="warning" tone="caution">
            Quotes differ by more than 20% (up to {rep.spread_pct}%): different varieties or grades
          </Chip>
        </div>
      ) : null}
      {rep !== null && !useRep ? (
        <p className="font-label-xs text-label-xs text-on-surface-variant">
          A daily median could not be computed for this day ({describeRepUnavailable(rep)}); the row
          shown is a single recorded quote.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5 font-label-xs text-label-xs text-on-surface-variant">
        <VerificationChip status={row.market.verification_status} />
        <StateMappingNote state={row.state} sourceLabel={row.source_labels.state} />
        <span>
          {row.state.name} ·{' '}
          <DistrictLine
            district={row.district}
            district_status={row.market.district_status}
            source_district_label={
              row.market.district_status === 'unresolved' ? row.source_labels.district : null
            }
          />
        </span>
      </div>
      <p className="font-label-xs text-label-xs text-outline">
        Source: {row.provenance.source_code} ·{' '}
        {row.provenance.is_historical_snapshot === false ? 'batch' : 'file'} row{' '}
        {row.provenance.source_row_number} ·{' '}
        {row.provenance.is_historical_snapshot === false
          ? 'official government API daily batch, not a live price'
          : 'historical record, not a live price'}
      </p>
    </article>
  );
}
