import { useState } from 'react';
import { formatDate, formatRupees, formatWholeRupees } from '../../services/agri/format';

/**
 * Plots observed historical daily modal prices (solid green line + dots) strictly separate from
 * predicted 1/3/7-day prices (dashed amber line) and their 80% uncertainty band (shaded area).
 * Missing historical dates are never interpolated.
 *
 * @param {{
 *   actualSeries: Array<{ observed_date: string, modal_price: number, raw_row_count?: number }>,
 *   forecastPoints?: Array<{ horizon_days: number, target_date: string, point_price: number, lower_price: number, upper_price: number }>,
 *   cutoffDate?: string | null,
 *   selectedHorizon?: string,
 *   unitLabel: string,
 * }} props
 */
export function ForecastChart({
  actualSeries,
  forecastPoints = [],
  cutoffDate = null,
  selectedHorizon = '7',
  unitLabel,
}) {
  const [activeKey, setActiveKey] = useState(/** @type {() => string | null} */ (() => null));

  if (actualSeries.length === 0) return null;

  const sortedActual = [...actualSeries].sort((a, b) =>
    a.observed_date.localeCompare(b.observed_date),
  );
  const sortedForecast = [...forecastPoints].sort((a, b) => a.horizon_days - b.horizon_days);

  const firstActual = sortedActual[0];
  const lastActual = sortedActual[sortedActual.length - 1];
  const anchorDate = cutoffDate ?? lastActual.observed_date;
  const endDate =
    sortedForecast.length > 0 ? sortedForecast[sortedForecast.length - 1].target_date : anchorDate;
  const todayIso = new Date().toISOString().slice(0, 10);
  const allTargetsPast =
    sortedForecast.length > 0 && sortedForecast.every((p) => p.target_date < todayIso);

  const t0 = Date.parse(`${firstActual.observed_date}T00:00:00Z`);
  const t1 = Date.parse(`${endDate}T00:00:00Z`);
  const spanMs = Math.max(t1 - t0, 864e5);

  const allY = [
    ...sortedActual.map((p) => p.modal_price),
    ...sortedForecast.flatMap((p) => [p.lower_price, p.point_price, p.upper_price]),
  ];
  const rawLo = Math.min(...allY);
  const rawHi = Math.max(...allY);
  const pad = rawHi === rawLo ? Math.max(50, rawHi * 0.05) : (rawHi - rawLo) * 0.06;
  const lo = Math.max(0, rawLo - pad);
  const hi = rawHi + pad;
  const mid = (lo + hi) / 2;

  const x = (/** @type {string} */ iso) =>
    76 + ((Date.parse(`${iso}T00:00:00Z`) - t0) / spanMs) * 626;
  const y = (/** @type {number} */ v) => 168 - ((v - lo) / (hi - lo)) * 148;

  // Build contiguous solid actual paths; split if a gap exceeds 7 days so long outages stay visible.
  /** @type {string[]} */
  const actualSegments = [];
  let currentSegment = '';
  for (let i = 0; i < sortedActual.length; i++) {
    const pt = sortedActual[i];
    const prev = i > 0 ? sortedActual[i - 1] : null;
    const gapDays = prev
      ? Math.round(
          (Date.parse(`${pt.observed_date}T00:00:00Z`) -
            Date.parse(`${prev.observed_date}T00:00:00Z`)) /
            864e5,
        )
      : 0;
    const cmd = !prev || gapDays > 7 ? 'M' : 'L';
    if (cmd === 'M' && currentSegment) {
      actualSegments.push(currentSegment);
      currentSegment = '';
    }
    currentSegment += `${currentSegment ? ' ' : ''}${cmd}${x(pt.observed_date).toFixed(1)} ${y(pt.modal_price).toFixed(1)}`;
  }
  if (currentSegment) actualSegments.push(currentSegment);

  const anchorX = x(anchorDate);
  const anchorY = y(lastActual.modal_price);

  const forecastLinePath =
    sortedForecast.length > 0
      ? [
          `M${anchorX.toFixed(1)} ${anchorY.toFixed(1)}`,
          ...sortedForecast.map(
            (p) => `L${x(p.target_date).toFixed(1)} ${y(p.point_price).toFixed(1)}`,
          ),
        ].join(' ')
      : '';

  const bandPoints =
    sortedForecast.length > 0
      ? [
          `${anchorX.toFixed(1)},${anchorY.toFixed(1)}`,
          ...sortedForecast.map(
            (p) => `${x(p.target_date).toFixed(1)},${y(p.upper_price).toFixed(1)}`,
          ),
          ...[...sortedForecast]
            .reverse()
            .map((p) => `${x(p.target_date).toFixed(1)},${y(p.lower_price).toFixed(1)}`),
          `${anchorX.toFixed(1)},${anchorY.toFixed(1)}`,
        ].join(' ')
      : '';

  const ticks = [
    [20, formatRupees(Math.round(hi))],
    [94, formatRupees(Math.round(mid))],
    [168, formatRupees(Math.round(lo))],
  ];

  const activeActual = sortedActual.find((p) => `a:${p.observed_date}` === activeKey) ?? null;
  const activeForecast = sortedForecast.find((p) => `f:${p.horizon_days}` === activeKey) ?? null;

  return (
    <figure className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 font-label-xs text-label-xs text-on-surface-variant">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 font-semibold text-on-surface">
            <span className="inline-block h-0.5 w-4 bg-[#004c22]" aria-hidden="true" />
            Historical actuals (solid)
          </span>
          {sortedForecast.length > 0 ? (
            <>
              <span className="inline-flex items-center gap-1.5 font-semibold text-on-surface">
                <span
                  className="inline-block h-0 w-4 border-t-2 border-dashed border-[#b05600]"
                  aria-hidden="true"
                />
                {allTargetsPast
                  ? 'Historical-cutoff estimate (dashed)'
                  : 'Forecast estimate (dashed)'}
              </span>
              <span className="inline-flex items-center gap-1.5 font-semibold text-on-surface">
                <span
                  className="inline-block h-3 w-4 rounded-sm bg-[#b05600]/20"
                  aria-hidden="true"
                />
                80% error band
              </span>
            </>
          ) : null}
        </div>
        {activeKey ? (
          <button
            type="button"
            onClick={() => setActiveKey(null)}
            className="font-semibold text-on-surface-variant underline"
          >
            Clear point
          </button>
        ) : null}
      </div>

      <p className="font-label-xs text-label-xs text-on-surface-variant" aria-live="polite">
        {activeForecast ? (
          <span className="font-bold text-[#9c4c00]">
            {activeForecast.target_date < todayIso ? 'Historical-cutoff estimate' : 'Estimate'} (+
            {activeForecast.horizon_days}d · {formatDate(activeForecast.target_date)}):{' '}
            {formatWholeRupees(activeForecast.point_price)} (80% band{' '}
            {formatWholeRupees(activeForecast.lower_price)} –{' '}
            {formatWholeRupees(activeForecast.upper_price)})
          </span>
        ) : activeActual ? (
          <span className="font-bold text-primary">
            Observed actual ({formatDate(activeActual.observed_date)}):{' '}
            {formatRupees(activeActual.modal_price)}
          </span>
        ) : (
          <span>
            Hover or tap any point to inspect whether a price is an observed historical record or a{' '}
            {allTargetsPast ? 'historical-cutoff estimate' : 'forecast estimate'}.
          </span>
        )}
      </p>

      <div
        className="relative w-full rounded-xl bg-surface-container-low px-2 py-2"
        role="img"
        aria-label={
          sortedForecast.length > 0
            ? allTargetsPast
              ? `Historical modal prices from ${formatDate(firstActual.observed_date)} to ${formatDate(anchorDate)} followed by dashed historical-cutoff 1-to-7 day estimates up to ${formatDate(endDate)} (${unitLabel})`
              : `Historical modal prices from ${formatDate(firstActual.observed_date)} to ${formatDate(anchorDate)} followed by dashed 1-to-7 day forecast estimates up to ${formatDate(endDate)} (${unitLabel})`
            : `Historical modal prices from ${formatDate(firstActual.observed_date)} to ${formatDate(anchorDate)} (${unitLabel}); no forecast plotted`
        }
      >
        <svg className="block h-auto max-h-56 w-full" viewBox="0 0 720 192" aria-hidden="true">
          {ticks.map(([gy, label]) => (
            <g key={gy}>
              <text
                x="66"
                y={Number(gy) + 4}
                textAnchor="end"
                fill="#5f665f"
                fontSize="11"
                fontWeight="600"
              >
                {label}
              </text>
              <line
                x1="76"
                x2="702"
                y1={gy}
                y2={gy}
                stroke="#e1e3e1"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
            </g>
          ))}

          {sortedForecast.length > 0 ? (
            <>
              <line
                x1={anchorX}
                x2={anchorX}
                y1="14"
                y2="174"
                stroke="#757875"
                strokeDasharray="2 3"
                strokeWidth="1"
              />
              <text
                x={Math.min(anchorX, 665)}
                y="12"
                textAnchor="middle"
                fill="#5f665f"
                fontSize="10"
                fontWeight="700"
              >
                Cutoff
              </text>
              <polygon points={bandPoints} fill="#b05600" fillOpacity="0.18" />
              <path
                d={forecastLinePath}
                fill="none"
                stroke="#b05600"
                strokeDasharray="6 4"
                strokeWidth="2.5"
              />
            </>
          ) : null}

          {actualSegments.map((seg) => (
            <path key={seg} d={seg} fill="none" stroke="#004c22" strokeWidth="2.5" />
          ))}

          {sortedActual.map((pt) => {
            const key = `a:${pt.observed_date}`;
            const active = activeKey === key;
            return (
              <circle
                key={key}
                cx={x(pt.observed_date)}
                cy={y(pt.modal_price)}
                r={active ? '5' : '3'}
                fill={active ? '#004c22' : '#1b5e20'}
                className="cursor-pointer"
                onMouseEnter={() => setActiveKey(key)}
                onClick={() => setActiveKey(key)}
              >
                <title>{`Actual ${formatDate(pt.observed_date)}: ${formatRupees(pt.modal_price)}`}</title>
              </circle>
            );
          })}

          {sortedForecast.map((pt) => {
            const key = `f:${pt.horizon_days}`;
            const active = activeKey === key || String(pt.horizon_days) === selectedHorizon;
            const cx = x(pt.target_date);
            const cy = y(pt.point_price);
            return (
              <g key={key}>
                <line
                  x1={cx}
                  x2={cx}
                  y1={y(pt.upper_price)}
                  y2={y(pt.lower_price)}
                  stroke="#b05600"
                  strokeOpacity="0.45"
                  strokeWidth="1.5"
                />
                <circle
                  cx={cx}
                  cy={cy}
                  r={active ? '6' : '4'}
                  fill="#ffffff"
                  stroke="#b05600"
                  strokeWidth={active ? '3' : '2'}
                  className="cursor-pointer"
                  onMouseEnter={() => setActiveKey(key)}
                  onClick={() => setActiveKey(key)}
                >
                  <title>{`${pt.target_date < todayIso ? 'Historical-cutoff estimate' : 'Forecast'} +${pt.horizon_days}d (${formatDate(pt.target_date)}): ${formatWholeRupees(pt.point_price)} (${formatWholeRupees(pt.lower_price)}–${formatWholeRupees(pt.upper_price)})`}</title>
                </circle>
              </g>
            );
          })}
        </svg>
      </div>

      <figcaption className="flex flex-col gap-1 font-label-xs text-label-xs text-on-surface-variant sm:flex-row sm:items-center sm:justify-between">
        <span className="whitespace-nowrap">Start: {formatDate(firstActual.observed_date)}</span>
        <span className="sm:text-center">
          Cutoff: {formatDate(anchorDate)} · {unitLabel}
        </span>
        <span className="whitespace-nowrap sm:text-right">
          {sortedForecast.length > 0
            ? allTargetsPast
              ? `Target end (past cutoff): ${formatDate(endDate)}`
              : `Horizon end: ${formatDate(endDate)}`
            : `Latest: ${formatDate(lastActual.observed_date)}`}
        </span>
      </figcaption>
    </figure>
  );
}
