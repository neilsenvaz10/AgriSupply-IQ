"""Causal preparation, unit checks, anomaly screening and eligibility rules for mandi prices."""

from __future__ import annotations

import datetime as dt
import math
import statistics
from dataclasses import dataclass

from app.schemas.forecast import (
    ActualDailyPoint,
    ActualSeriesBlock,
    EligibilityReport,
    MandiObservationInput,
    UnitMetadata,
)

SUPPORTED_COMMODITIES = frozenset({"potato"})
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


def _causal_unit_anomaly(price: float, prior_daily_prices: list[float]) -> bool:
    if price < MIN_PLAUSIBLE_QUINTAL_INR or price > MAX_PLAUSIBLE_QUINTAL_INR:
        return True
    if len(prior_daily_prices) >= MIN_CAUSAL_SCALE_HISTORY:
        ref = statistics.median(prior_daily_prices[-CAUSAL_SCALE_WINDOW:])
        if ref > 0 and (price < MIN_CAUSAL_RATIO * ref or price > MAX_CAUSAL_RATIO * ref):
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
            obs.unit_basis.strip().lower(),
        )
        for obs in positive_rows
    }

    reasons: list[str] = []
    if not supported_commodity:
        reasons.append(
            "commodity_not_supported: Milestone 12.1 currently enables eligible Potato mandis only."
        )

    mixed_units = len(unit_tuples) > 1
    single_unit = next(iter(unit_tuples)) if len(unit_tuples) == 1 else None
    unsupported_unit = single_unit is not None and (
        single_unit[0] != SUPPORTED_CURRENCY or single_unit[1] != SUPPORTED_UNIT
    )
    unit_consistent = not mixed_units and not unsupported_unit and single_unit is not None

    if mixed_units:
        reasons.append(
            "mixed_units: observations mix currencies, units or unit bases and cannot be combined."
        )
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
            unit_note="Incompatible currencies, units or unit bases detected; series rejected.",
        )
    elif single_unit is not None:
        currency, unit, basis = single_unit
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

    # Group positive rows chronologically to perform strictly causal anomaly screening per date.
    by_date_raw: dict[dt.date, list[float]] = {}
    if not mixed_units and not unsupported_unit:
        for obs in positive_rows:
            if obs.modal_price is not None:
                by_date_raw.setdefault(obs.observed_date, []).append(float(obs.modal_price))

    daily_prices: dict[dt.date, float] = {}
    daily_counts: dict[dt.date, int] = {}
    prior_clean_medians: list[float] = []
    screened_anomalies = 0
    valid_rows = 0

    for obs_date in sorted(by_date_raw):
        clean_for_day: list[float] = []
        for val in by_date_raw[obs_date]:
            if _causal_unit_anomaly(val, prior_clean_medians):
                screened_anomalies += 1
            else:
                clean_for_day.append(val)
        if clean_for_day:
            med = round(statistics.median(clean_for_day), 2)
            daily_prices[obs_date] = med
            daily_counts[obs_date] = len(clean_for_day)
            prior_clean_medians.append(med)
            valid_rows += len(clean_for_day)

    dates_asc = sorted(daily_prices)
    observed_days = len(dates_asc)
    first_date = dates_asc[0] if dates_asc else None
    last_date = dates_asc[-1] if dates_asc else None
    cutoff_date = as_of_date if as_of_date is not None else last_date

    if first_date is not None and last_date is not None:
        span_days = (last_date - first_date).days + 1
        coverage_ratio = round(observed_days / span_days, 4)
        gaps = [(dates_asc[i] - dates_asc[i - 1]).days for i in range(1, len(dates_asc))]
        max_gap_days = max(gaps) if gaps else 0
    else:
        span_days = 0
        coverage_ratio = 0.0
        max_gap_days = 0

    if single_unit is not None and not mixed_units and not unsupported_unit:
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

    eligible = (
        supported_commodity
        and unit_consistent
        and observed_days >= MIN_OBSERVED_DAYS
        and coverage_ratio >= MIN_COVERAGE_RATIO
        and max_gap_days <= MAX_GAP_DAYS
    )

    if last_date is not None:
        window_start = last_date - dt.timedelta(days=window_days - 1)
        trailing_series = [
            ActualDailyPoint(
                observed_date=d,
                modal_price=daily_prices[d],
                raw_row_count=daily_counts[d],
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
    )
