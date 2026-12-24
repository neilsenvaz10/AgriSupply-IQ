"""Causal preparation, unit checks, anomaly screening and eligibility rules for mandi prices."""

from __future__ import annotations

import datetime as dt
import math
import statistics
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

from app.schemas.forecast import (
    ActualDailyPoint,
    ActualSeriesBlock,
    EligibilityReport,
    MandiObservationInput,
    UnitMetadata,
)

# Commodities with enough continuous daily mandi history for the baseline forecasts. Every market is
# still checked individually (365 days, 60% coverage, 31-day gap) and backtested per request.
SUPPORTED_COMMODITIES = frozenset({"potato", "onion", "wheat"})
SUPPORTED_CURRENCY = "INR"
SUPPORTED_UNIT = "quintal"

MIN_OBSERVED_DAYS = 365
MIN_COVERAGE_RATIO = 0.60
MAX_GAP_DAYS = 31

# Wholesale quintal bounds + causal scale check prevent Rs./kg or 10x typos from corrupting models.
MIN_PLAUSIBLE_QUINTAL_INR = 100.0
MAX_PLAUSIBLE_QUINTAL_INR = 15000.0
MIN_CAUSAL_RATIO = 0.20
MAX_CAUSAL_RATIO = 5.0
CAUSAL_SCALE_WINDOW = 30
MIN_CAUSAL_SCALE_HISTORY = 7

_TWO_DP = Decimal("0.01")
_HUNDRED = Decimal("100")
_TWENTY = Decimal("20")
_MIN_PLAUSIBLE_DEC = Decimal("100")
_MAX_PLAUSIBLE_DEC = Decimal("15000")
_MIN_CAUSAL_RATIO_DEC = Decimal("0.20")
_MAX_CAUSAL_RATIO_DEC = Decimal("5.0")


def _to_decimal(value: float | Decimal) -> Decimal:
    return value if isinstance(value, Decimal) else Decimal(str(value))


def _round_half_up_2(value: Decimal) -> Decimal:
    """Round exact Decimal to 2 decimal places using ROUND_HALF_UP (matches SQL numeric & JS)."""
    return value.quantize(_TWO_DP, rounding=ROUND_HALF_UP)


@dataclass(frozen=True)
class PreparedMandiSeries:
    supported_commodity: bool
    unit_consistent: bool
    eligible: bool
    primary_reason: str | None
    cutoff_date: dt.date | None
    daily_prices: dict[dt.date, float]
    dates_asc: list[dt.date]
    unit: UnitMetadata
    eligibility: EligibilityReport
    actuals: ActualSeriesBlock
    dataset_last_observed_date: dt.date | None = None
    active_regime: Literal["historical", "recent"] | None = None
    regime_start_date: dt.date | None = None
    regime_end_date: dt.date | None = None
    separated_recent_observed_days: int | None = None


@dataclass(frozen=True)
class _ContiguousRegime:
    dates: list[dt.date]
    daily_prices: dict[dt.date, float]
    daily_counts: dict[dt.date, int]
    has_non_historical: bool
    observed_days: int
    span_days: int
    coverage_ratio: float
    max_gap_days: int


def _split_clean_regimes(
    dates_asc: list[dt.date],
    daily_prices: dict[dt.date, float],
    daily_counts: dict[dt.date, int],
    daily_non_hist: dict[dt.date, bool],
) -> list[_ContiguousRegime]:
    if not dates_asc:
        return []
    groups: list[list[dt.date]] = [[dates_asc[0]]]
    for idx in range(1, len(dates_asc)):
        if (dates_asc[idx] - dates_asc[idx - 1]).days > MAX_GAP_DAYS:
            groups.append([dates_asc[idx]])
        else:
            groups[-1].append(dates_asc[idx])

    regimes: list[_ContiguousRegime] = []
    for g in groups:
        observed = len(g)
        span = (g[-1] - g[0]).days + 1
        cov = round(observed / span, 4)
        gaps = [(g[i] - g[i - 1]).days for i in range(1, len(g))]
        regimes.append(
            _ContiguousRegime(
                dates=g,
                daily_prices={d: daily_prices[d] for d in g},
                daily_counts={d: daily_counts[d] for d in g},
                has_non_historical=any(daily_non_hist[d] for d in g),
                observed_days=observed,
                span_days=span,
                coverage_ratio=cov,
                max_gap_days=max(gaps) if gaps else 0,
            )
        )
    return regimes


def _causal_unit_anomaly(
    price: float | Decimal, prior_daily_prices: list[float] | list[Decimal]
) -> bool:
    price_dec = _to_decimal(price)
    if price_dec < _MIN_PLAUSIBLE_DEC or price_dec > _MAX_PLAUSIBLE_DEC:
        return True
    if len(prior_daily_prices) >= MIN_CAUSAL_SCALE_HISTORY:
        tail = [_to_decimal(p) for p in prior_daily_prices[-CAUSAL_SCALE_WINDOW:]]
        ref = statistics.median(tail)
        if ref > 0 and (
            price_dec < _MIN_CAUSAL_RATIO_DEC * ref or price_dec > _MAX_CAUSAL_RATIO_DEC * ref
        ):
            return True
    return False


def prepare_mandi_series(
    commodity_name: str,
    observations: list[MandiObservationInput],
    *,
    as_of_date: dt.date | None = None,
    window_days: int = 90,
) -> PreparedMandiSeries:
    """Validate units, screen anomalies causally, canonicalize daily medians and check rules."""
    supported_commodity = commodity_name.strip().lower() in SUPPORTED_COMMODITIES

    bounded = [obs for obs in observations if as_of_date is None or obs.observed_date <= as_of_date]
    total_input_rows = len(bounded)

    positive_rows: list[MandiObservationInput] = []
    excluded_non_positive = 0
    for obs in bounded:
        price = obs.modal_price
        if price is None or not math.isfinite(price) or price <= 0:
            excluded_non_positive += 1
        else:
            positive_rows.append(obs)

    unit_tuples = {
        (
            obs.price_currency.strip().upper(),
            obs.price_unit.strip().lower(),
        )
        for obs in positive_rows
    }
    basis_values = sorted({obs.unit_basis.strip().lower() for obs in positive_rows})

    reasons: list[str] = []
    if not supported_commodity:
        reasons.append(
            "commodity_not_supported: forecasts currently cover eligible Potato, Onion and "
            "Wheat mandis only."
        )

    mixed_units = len(unit_tuples) > 1
    single_unit = next(iter(unit_tuples)) if len(unit_tuples) == 1 else None
    unsupported_unit = single_unit is not None and (
        single_unit[0] != SUPPORTED_CURRENCY or single_unit[1] != SUPPORTED_UNIT
    )
    unit_consistent = not mixed_units and not unsupported_unit and single_unit is not None

    if mixed_units:
        reasons.append("mixed_units: observations mix currencies or units and cannot be combined.")
    elif unsupported_unit:
        reasons.append(
            "unsupported_unit: only INR/quintal observations are supported in Milestone 12.1."
        )
    elif single_unit is None:
        reasons.append("insufficient_history: no valid positive modal-price observations found.")

    if mixed_units:
        unit_meta = UnitMetadata(
            price_currency=None,
            price_unit=None,
            unit_basis="mixed",
            unit_note="Incompatible currencies or units detected; series rejected.",
        )
    elif single_unit is not None:
        currency, unit = single_unit
        basis = basis_values[0] if len(basis_values) == 1 else "+".join(basis_values)
        note = (
            "Prices are assumed to be INR per quintal (unit_basis 'assumed_from_documentation'); "
            "the historical source files state no unit."
            if basis == "assumed_from_documentation"
            else f"Unit stated as {currency}/{unit} ({basis})."
        )
        unit_meta = UnitMetadata(
            price_currency=currency,
            price_unit=unit,
            unit_basis=basis,
            unit_note=note,
        )
    else:
        unit_meta = UnitMetadata(
            price_currency=None,
            price_unit=None,
            unit_basis="unavailable",
            unit_note="No valid positive observations available to determine unit.",
        )

    # Group positive rows chronologically and screen causally within each raw contiguous regime
    # (> MAX_GAP_DAYS breaks any stale price reference window across separated regimes).
    by_date_raw: dict[dt.date, list[tuple[float, float | None, float | None, bool]]] = {}
    if not mixed_units and not unsupported_unit:
        for obs in positive_rows:
            if obs.modal_price is not None:
                min_p = (
                    float(obs.min_price)
                    if obs.min_price is not None
                    and math.isfinite(obs.min_price)
                    and obs.min_price > 0
                    else None
                )
                max_p = (
                    float(obs.max_price)
                    if obs.max_price is not None
                    and math.isfinite(obs.max_price)
                    and obs.max_price > 0
                    else None
                )
                by_date_raw.setdefault(obs.observed_date, []).append(
                    (float(obs.modal_price), min_p, max_p, obs.is_historical_snapshot is False)
                )

    raw_dates_sorted = sorted(by_date_raw)
    raw_groups: list[list[dt.date]] = []
    for obs_date in raw_dates_sorted:
        if not raw_groups or (obs_date - raw_groups[-1][-1]).days > MAX_GAP_DAYS:
            raw_groups.append([obs_date])
        else:
            raw_groups[-1].append(obs_date)

    overall_daily_prices: dict[dt.date, float] = {}
    overall_daily_counts: dict[dt.date, int] = {}
    overall_daily_non_hist: dict[dt.date, bool] = {}
    overall_daily_mins: dict[dt.date, float] = {}
    overall_daily_maxs: dict[dt.date, float] = {}
    overall_daily_spreads: dict[dt.date, float] = {}
    overall_daily_high_disp: dict[dt.date, bool] = {}
    screened_anomalies = 0
    valid_rows = 0

    for raw_group in raw_groups:
        prior_clean_medians: list[Decimal] = []
        for obs_date in raw_group:
            clean_for_day: list[tuple[Decimal, Decimal, Decimal]] = []
            day_has_non_hist = False
            for val, min_p, max_p, is_non_hist in by_date_raw[obs_date]:
                val_dec = _to_decimal(val)
                if _causal_unit_anomaly(val_dec, prior_clean_medians):
                    screened_anomalies += 1
                else:
                    min_dec = _to_decimal(min_p) if min_p is not None else None
                    max_dec = _to_decimal(max_p) if max_p is not None else None
                    clean_min = (
                        min_dec
                        if min_dec is not None
                        and _MIN_PLAUSIBLE_DEC <= min_dec <= _MAX_PLAUSIBLE_DEC
                        else val_dec
                    )
                    clean_max = (
                        max_dec
                        if max_dec is not None
                        and _MIN_PLAUSIBLE_DEC <= max_dec <= _MAX_PLAUSIBLE_DEC
                        else val_dec
                    )
                    clean_for_day.append((val_dec, clean_min, clean_max))
                    if is_non_hist:
                        day_has_non_hist = True
            if clean_for_day:
                clean_modals = [entry[0] for entry in clean_for_day]
                med_exact = statistics.median(clean_modals)
                med = float(_round_half_up_2(med_exact))
                valid_modal_min = min(clean_modals)
                valid_modal_max = max(clean_modals)
                spread_dec = (
                    _round_half_up_2(
                        ((valid_modal_max - valid_modal_min) / valid_modal_min) * _HUNDRED
                    )
                    if len(clean_modals) >= 2 and valid_modal_min > 0
                    else Decimal("0.00")
                )
                overall_daily_prices[obs_date] = med
                overall_daily_counts[obs_date] = len(clean_for_day)
                overall_daily_non_hist[obs_date] = day_has_non_hist
                overall_daily_mins[obs_date] = float(
                    _round_half_up_2(min(entry[1] for entry in clean_for_day))
                )
                overall_daily_maxs[obs_date] = float(
                    _round_half_up_2(max(entry[2] for entry in clean_for_day))
                )
                overall_daily_spreads[obs_date] = float(spread_dec)
                overall_daily_high_disp[obs_date] = len(clean_modals) >= 2 and spread_dec > _TWENTY
                # Preserve exact unrounded Decimal median internally for trailing causal screening.
                prior_clean_medians.append(med_exact)
                valid_rows += len(clean_for_day)

    overall_dates_asc = sorted(overall_daily_prices)
    regimes = _split_clean_regimes(
        overall_dates_asc,
        overall_daily_prices,
        overall_daily_counts,
        overall_daily_non_hist,
    )
    qualifying_regimes = [
        r
        for r in regimes
        if supported_commodity
        and unit_consistent
        and r.observed_days >= MIN_OBSERVED_DAYS
        and r.coverage_ratio >= MIN_COVERAGE_RATIO
        and r.max_gap_days <= MAX_GAP_DAYS
    ]

    active_regime: Literal["historical", "recent"] | None = None
    regime_start_date: dt.date | None = None
    regime_end_date: dt.date | None = None
    separated_recent_observed_days: int | None = None
    dataset_last_observed_date = overall_dates_asc[-1] if overall_dates_asc else None

    if qualifying_regimes:
        selected = qualifying_regimes[-1]
        dates_asc = selected.dates
        daily_prices = selected.daily_prices
        daily_counts = selected.daily_counts
        observed_days = selected.observed_days
        first_date = dates_asc[0]
        last_date = dates_asc[-1]
        span_days = selected.span_days
        coverage_ratio = selected.coverage_ratio
        max_gap_days = selected.max_gap_days
        is_latest_regime = selected is regimes[-1]
        if is_latest_regime and (selected.has_non_historical or len(regimes) > 1):
            active_regime = "recent"
        else:
            active_regime = "historical"
        regime_start_date = first_date
        regime_end_date = last_date
        if not is_latest_regime:
            separated_count = sum(len(r.dates) for r in regimes if r.dates[0] > selected.dates[-1])
            separated_recent_observed_days = separated_count if separated_count > 0 else None
    else:
        dates_asc = overall_dates_asc
        daily_prices = overall_daily_prices
        daily_counts = overall_daily_counts
        observed_days = len(dates_asc)
        first_date = dates_asc[0] if dates_asc else None
        last_date = dates_asc[-1] if dates_asc else None
        if first_date is not None and last_date is not None:
            span_days = (last_date - first_date).days + 1
            coverage_ratio = round(observed_days / span_days, 4)
            gaps = [(dates_asc[i] - dates_asc[i - 1]).days for i in range(1, len(dates_asc))]
            max_gap_days = max(gaps) if gaps else 0
        else:
            span_days = 0
            coverage_ratio = 0.0
            max_gap_days = 0

    cutoff_date = as_of_date if as_of_date is not None else last_date

    if (
        not qualifying_regimes
        and single_unit is not None
        and not mixed_units
        and not unsupported_unit
    ):
        if observed_days < MIN_OBSERVED_DAYS:
            reasons.append(
                f"insufficient_history: {observed_days} clean observed days "
                f"(< {MIN_OBSERVED_DAYS} required)."
            )
        elif coverage_ratio < MIN_COVERAGE_RATIO:
            reasons.append(
                f"sparse_coverage: {coverage_ratio:.1%} coverage across span "
                f"(< {MIN_COVERAGE_RATIO:.0%} required)."
            )
        if max_gap_days > MAX_GAP_DAYS:
            reasons.append(
                f"excessive_gap: maximum gap is {max_gap_days} days "
                f"(> {MAX_GAP_DAYS} days allowed)."
            )

    eligible = bool(qualifying_regimes)

    if last_date is not None:
        window_start = last_date - dt.timedelta(days=window_days - 1)
        trailing_series = [
            ActualDailyPoint(
                observed_date=d,
                modal_price=daily_prices[d],
                raw_row_count=daily_counts[d],
                min_price=overall_daily_mins.get(d),
                max_price=overall_daily_maxs.get(d),
                spread_pct=overall_daily_spreads.get(d),
                high_intraday_dispersion=overall_daily_high_disp.get(d, False),
            )
            for d in dates_asc
            if d >= window_start
        ]
    else:
        trailing_series = []

    eligibility = EligibilityReport(
        eligible=eligible,
        supported_commodity=supported_commodity,
        unit_consistent=unit_consistent,
        observed_days=observed_days,
        min_observed_days_required=MIN_OBSERVED_DAYS,
        span_days=span_days,
        coverage_ratio=coverage_ratio,
        min_coverage_ratio_required=MIN_COVERAGE_RATIO,
        max_gap_days=max_gap_days,
        max_gap_days_allowed=MAX_GAP_DAYS,
        total_input_rows=total_input_rows,
        valid_rows=valid_rows,
        excluded_non_positive_rows=excluded_non_positive,
        screened_unit_anomaly_rows=screened_anomalies,
        reasons=reasons,
        contiguous_regimes_count=len(regimes),
        active_regime=active_regime,
    )

    actuals = ActualSeriesBlock(
        first_observed_date=first_date,
        last_observed_date=last_date,
        observed_days_count=observed_days,
        series=trailing_series,
    )

    primary_reason = reasons[0].split(":", 1)[0] if reasons else None
    return PreparedMandiSeries(
        supported_commodity=supported_commodity,
        unit_consistent=unit_consistent,
        eligible=eligible,
        primary_reason=primary_reason,
        cutoff_date=cutoff_date,
        daily_prices=daily_prices,
        dates_asc=dates_asc,
        unit=unit_meta,
        eligibility=eligibility,
        actuals=actuals,
        dataset_last_observed_date=dataset_last_observed_date,
        active_regime=active_regime,
        regime_start_date=regime_start_date,
        regime_end_date=regime_end_date,
        separated_recent_observed_days=separated_recent_observed_days,
    )
