"""Request and response schemas for ``POST /v1/forecast/mandi-modal``."""

from __future__ import annotations

import datetime as dt
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

HorizonDays = Literal[1, 3, 7]
BaselineName = Literal["persistence", "rolling_7d_median"]


class CommodityRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str | None = Field(default=None, max_length=64)
    name: str = Field(min_length=1, max_length=80)


class MarketRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str | None = Field(default=None, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    state_name: str | None = Field(default=None, max_length=80)
    verification_status: Literal["unverified", "verified"] = "unverified"
    district_status: Literal["resolved", "unresolved"] = "unresolved"


class MandiObservationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    observed_date: dt.date
    modal_price: float | None
    min_price: float | None = None
    max_price: float | None = None
    price_currency: str = Field(default="INR", min_length=1, max_length=16)
    price_unit: str = Field(default="quintal", min_length=1, max_length=32)
    unit_basis: str = Field(
        default="assumed_from_documentation",
        min_length=1,
        max_length=64,
    )
    variety_label: str | None = Field(default=None, max_length=120)
    grade: str | None = Field(default=None, max_length=64)
    quality_status: str | None = Field(default=None, max_length=32)
    quality_flags: list[str] = Field(default_factory=list, max_length=20)
    is_historical_snapshot: bool | None = None


class MandiModalForecastRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    commodity: CommodityRef
    market: MarketRef
    observations: list[MandiObservationInput] = Field(min_length=1, max_length=5000)
    horizons: list[HorizonDays] = Field(
        default_factory=lambda: [1, 3, 7], min_length=1, max_length=3
    )
    as_of_date: dt.date | None = None
    window_days: int = Field(default=90, ge=7, le=366)

    @field_validator("horizons")
    @classmethod
    def _normalize_horizons(cls, values: list[HorizonDays]) -> list[HorizonDays]:
        return sorted(set(values))


class UnitMetadata(BaseModel):
    price_currency: str | None
    price_unit: str | None
    unit_basis: str
    unit_note: str


class EligibilityReport(BaseModel):
    eligible: bool
    supported_commodity: bool
    unit_consistent: bool
    observed_days: int
    min_observed_days_required: int
    span_days: int
    coverage_ratio: float
    min_coverage_ratio_required: float
    max_gap_days: int
    max_gap_days_allowed: int
    total_input_rows: int
    valid_rows: int
    excluded_non_positive_rows: int
    screened_unit_anomaly_rows: int
    reasons: list[str]
    contiguous_regimes_count: int = 0
    active_regime: Literal["historical", "recent"] | None = None


class ActualDailyPoint(BaseModel):
    observed_date: dt.date
    modal_price: float
    raw_row_count: int
    min_price: float | None = None
    max_price: float | None = None
    spread_pct: float | None = None
    high_intraday_dispersion: bool = False


class ActualSeriesBlock(BaseModel):
    aggregation: Literal["daily_median_modal_price"] = "daily_median_modal_price"
    first_observed_date: dt.date | None
    last_observed_date: dt.date | None
    observed_days_count: int
    series: list[ActualDailyPoint]


class ModelHorizonMetrics(BaseModel):
    model_id: BaselineName
    evaluated_count: int
    target_availability_pct: float
    mae: float
    rmse: float
    wape_pct: float
    pi80_evaluated_count: int
    pi80_coverage_pct: float | None
    pi80_mean_width: float | None


class HorizonBacktestComparison(BaseModel):
    horizon_days: HorizonDays
    selected_model: BaselineName
    persistence: ModelHorizonMetrics
    rolling_7d_median: ModelHorizonMetrics


class ForecastPoint(BaseModel):
    horizon_days: HorizonDays
    target_date: dt.date
    point_price: float
    lower_price: float
    upper_price: float
    interval_half_width: float
    selected_model: BaselineName
    backtest: ModelHorizonMetrics


class BacktestSummary(BaseModel):
    warmup_days: int
    calibration_window: int
    horizons: list[HorizonBacktestComparison]


class ForecastBlock(BaseModel):
    cutoff_date: dt.date
    is_live_forecast: Literal[False] = False
    dataset_last_observed_date: dt.date
    regime: Literal["historical", "recent"] = "historical"
    regime_start_date: dt.date | None = None
    regime_end_date: dt.date | None = None
    separated_recent_observed_days: int | None = None
    selected_model: BaselineName
    selection_reason: str
    model_version: str
    generated_at: dt.datetime
    interval_level: float = Field(default=0.80, ge=0.0, le=1.0)
    interval_method: Literal["causal_empirical_conformal_residuals"] = (
        "causal_empirical_conformal_residuals"
    )
    points: list[ForecastPoint]
    backtest_summary: BacktestSummary


class ForecastMeta(BaseModel):
    data_status: Literal["historical_snapshot"] = "historical_snapshot"
    is_live: Literal[False] = False
    notice: str


class MandiModalForecastResponse(BaseModel):
    status: Literal["available", "unavailable"]
    reason: str | None = None
    commodity: CommodityRef
    market: MarketRef
    unit: UnitMetadata
    eligibility: EligibilityReport
    actuals: ActualSeriesBlock
    forecast: ForecastBlock | None = None
    disclosures: list[str]
    meta: ForecastMeta
