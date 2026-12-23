"""Top-level mandi modal-price forecast orchestrator for Milestone 12.1."""

from __future__ import annotations

import datetime as dt

from app.data_prep.mandi_series import prepare_mandi_series
from app.evaluation.backtest import evaluate_and_forecast
from app.schemas.forecast import (
    ForecastBlock,
    ForecastMeta,
    MandiModalForecastRequest,
    MandiModalForecastResponse,
)

MODEL_VERSION = "m12.1-baseline-1.0.0"

_STANDARD_DISCLOSURES = (
    "Projections are anchored to the historical cutoff date (last observed date in the "
    "supplied series), not live market feeds.",
    "Observed prices represent historical mandi modal snapshots and may carry "
    "unit_basis='assumed_from_documentation' (INR/quintal).",
    "Missing market days are never interpolated or filled with state or national prices.",
    "Forecast intervals reflect causal 80% historical error bands, not guaranteed future "
    "selling prices.",
)


def _build_disclosures(
    *,
    cutoff_date: dt.date | None,
    verification_status: str,
    district_status: str,
    screened_anomalies: int,
) -> list[str]:
    notes = list(_STANDARD_DISCLOSURES)
    if cutoff_date is not None:
        notes.append(f"Forecast cutoff date: {cutoff_date.isoformat()}.")
    if verification_status == "unverified":
        notes.append(
            "Market identity is unverified (created from historical source labels "
            "without an authoritative market list)."
        )
    if district_status == "unresolved":
        notes.append("Market district association remains unresolved in geographic reference data.")
    if screened_anomalies > 0:
        notes.append(
            f"Screened {screened_anomalies} likely unit-scale anomaly row(s) causally "
            "before computing baselines and intervals."
        )
    return notes


def generate_mandi_modal_forecast(
    request: MandiModalForecastRequest,
) -> MandiModalForecastResponse:
    """Evaluate eligibility and produce 1/3/7d baseline modal-price forecasts or ``unavailable``."""
    prepared = prepare_mandi_series(
        request.commodity.name,
        request.observations,
        as_of_date=request.as_of_date,
        window_days=request.window_days,
    )

    last_date = prepared.actuals.last_observed_date
    disclosures = _build_disclosures(
        cutoff_date=prepared.cutoff_date,
        verification_status=request.market.verification_status,
        district_status=request.market.district_status,
        screened_anomalies=prepared.eligibility.screened_unit_anomaly_rows,
    )
    meta = ForecastMeta(
        notice=(
            f"Historical snapshot cutoff at {prepared.cutoff_date.isoformat()}: "
            "actuals and model projections are kept strictly separate and are not live prices."
            if prepared.cutoff_date is not None
            else "Historical snapshot input only; not a live market price."
        )
    )

    if not prepared.eligible or prepared.cutoff_date is None or last_date is None:
        reason = "; ".join(prepared.eligibility.reasons) or "Series is ineligible for forecasting."
        return MandiModalForecastResponse(
            status="unavailable",
            reason=reason,
            commodity=request.commodity,
            market=request.market,
            unit=prepared.unit,
            eligibility=prepared.eligibility,
            actuals=prepared.actuals,
            forecast=None,
            disclosures=disclosures,
            meta=meta,
        )

    # Reject stale cutoffs that jump past the last real observation by > 31 days without data.
    stale_gap = (prepared.cutoff_date - last_date).days
    if stale_gap > prepared.eligibility.max_gap_days_allowed:
        reason = (
            f"stale_cutoff: as_of_date ({prepared.cutoff_date.isoformat()}) is {stale_gap} days "
            f"after last observed price ({last_date.isoformat()}); exceeds "
            f"{prepared.eligibility.max_gap_days_allowed} days."
        )
        updated_elig = prepared.eligibility.model_copy(
            update={"eligible": False, "reasons": [*prepared.eligibility.reasons, reason]}
        )
        return MandiModalForecastResponse(
            status="unavailable",
            reason=reason,
            commodity=request.commodity,
            market=request.market,
            unit=prepared.unit,
            eligibility=updated_elig,
            actuals=prepared.actuals,
            forecast=None,
            disclosures=disclosures,
            meta=meta,
        )

    eval_result = evaluate_and_forecast(
        prepared.daily_prices,
        prepared.dates_asc,
        cutoff_date=last_date,
        horizons=request.horizons,
    )
    if (
        not eval_result.available
        or eval_result.selected_model is None
        or eval_result.backtest_summary is None
    ):
        reason = eval_result.reason or "Chronological backtesting failed eligibility requirements."
        updated_elig = prepared.eligibility.model_copy(
            update={"eligible": False, "reasons": [*prepared.eligibility.reasons, reason]}
        )
        return MandiModalForecastResponse(
            status="unavailable",
            reason=reason,
            commodity=request.commodity,
            market=request.market,
            unit=prepared.unit,
            eligibility=updated_elig,
            actuals=prepared.actuals,
            forecast=None,
            disclosures=disclosures,
            meta=meta,
        )

    forecast_block = ForecastBlock(
        cutoff_date=last_date,
        dataset_last_observed_date=last_date,
        selected_model=eval_result.selected_model,
        selection_reason=eval_result.selection_reason or "",
        model_version=MODEL_VERSION,
        generated_at=dt.datetime.now(dt.UTC),
        points=eval_result.points,
        backtest_summary=eval_result.backtest_summary,
    )

    return MandiModalForecastResponse(
        status="available",
        reason=None,
        commodity=request.commodity,
        market=request.market,
        unit=prepared.unit,
        eligibility=prepared.eligibility,
        actuals=prepared.actuals,
        forecast=forecast_block,
        disclosures=disclosures,
        meta=meta,
    )
