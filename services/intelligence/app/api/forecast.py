"""Forecast endpoints mounted under ``/v1/forecast``."""

from __future__ import annotations

from fastapi import APIRouter

from app.forecasting.service import generate_mandi_modal_forecast
from app.schemas.errors import ErrorResponse
from app.schemas.forecast import MandiModalForecastRequest, MandiModalForecastResponse

router = APIRouter(prefix="/v1/forecast", tags=["forecast"])


@router.post(
    "/mandi-modal",
    response_model=MandiModalForecastResponse,
    summary="Generate causal 1/3/7-day mandi modal price baseline forecasts",
    description=(
        "Evaluates continuity, unit consistency and unit-scale anomaly screening on supplied "
        "historical mandi modal observations (INR/quintal), runs chronological rolling-origin "
        "backtesting for persistence and rolling-7-day-median baselines, selects the lowest-MAE "
        "appropriate baseline per horizon, and emits causal 80% conformal prediction intervals "
        "or status='unavailable' when ineligible."
    ),
    responses={
        413: {"model": ErrorResponse},
        422: {"model": ErrorResponse},
        503: {"model": ErrorResponse},
    },
)
def forecast_mandi_modal(request: MandiModalForecastRequest) -> MandiModalForecastResponse:
    """Produce 1/3/7-day baseline forecasts or ``unavailable`` for one mandi series."""
    return generate_mandi_modal_forecast(request)
