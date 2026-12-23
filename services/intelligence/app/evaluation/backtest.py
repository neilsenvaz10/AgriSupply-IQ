"""Chronological backtesting, causal conformal 80% intervals and baseline selection."""

from __future__ import annotations

import datetime as dt
import math
from dataclasses import dataclass

from app.forecasting.baselines import predict_persistence, predict_rolling_7d_median
from app.schemas.forecast import (
    BacktestSummary,
    BaselineName,
    ForecastPoint,
    HorizonBacktestComparison,
    HorizonDays,
    ModelHorizonMetrics,
)

WARMUP_DAYS = 180
MIN_EVAL_PAIRS = 30
CALIBRATION_WINDOW = 180
MIN_CALIBRATION_RESIDUALS = 30
ALPHA = 0.20


@dataclass(frozen=True)
class EvaluationResult:
    available: bool
    reason: str | None
    selected_model: BaselineName | None
    selection_reason: str | None
    points: list[ForecastPoint]
    backtest_summary: BacktestSummary | None


def _conformal_radius(residuals: list[float], *, alpha: float = ALPHA) -> float:
    """Finite-sample conformal radius ``q_{1-alpha}(|actual - pred|)``."""
    abs_errors = sorted(abs(r) for r in residuals)
    n = len(abs_errors)
    idx = min(n - 1, math.ceil((1.0 - alpha) * (n + 1)) - 1)
    return abs_errors[max(0, idx)]


def _interval_bounds(point: float, radius: float) -> tuple[float, float]:
    lower = max(0.0, point - radius)
    upper = point + radius
    return round(lower, 2), round(upper, 2)


def _summarize_model(
    model_id: BaselineName,
    errors: list[tuple[float, float]],
    pi_covered: int,
    pi_widths: list[float],
    candidate_origins: int,
) -> ModelHorizonMetrics:
    n = len(errors)
    sum_ae = sum(abs(pred - actual) for actual, pred in errors)
    sum_se = sum((pred - actual) ** 2 for actual, pred in errors)
    sum_actual = sum(actual for actual, _ in errors)
    mae = round(sum_ae / n, 2)
    rmse = round(math.sqrt(sum_se / n), 2)
    wape_pct = round((sum_ae / sum_actual) * 100.0, 2) if sum_actual > 0 else 0.0
    pi_n = len(pi_widths)
    return ModelHorizonMetrics(
        model_id=model_id,
        evaluated_count=n,
        target_availability_pct=round((n / candidate_origins) * 100.0, 1)
        if candidate_origins > 0
        else 0.0,
        mae=mae,
        rmse=rmse,
        wape_pct=wape_pct,
        pi80_evaluated_count=pi_n,
        pi80_coverage_pct=round((pi_covered / pi_n) * 100.0, 1) if pi_n > 0 else None,
        pi80_mean_width=round(sum(pi_widths) / pi_n, 2) if pi_n > 0 else None,
    )


def evaluate_and_forecast(
    daily_prices: dict[dt.date, float],
    dates_asc: list[dt.date],
    *,
    cutoff_date: dt.date,
    horizons: list[HorizonDays],
) -> EvaluationResult:
    """Run chronological rolling-origin backtesting and generate causal 1/3/7d forecasts."""
    eval_dates = [d for d in dates_asc if d <= cutoff_date]
    if len(eval_dates) <= WARMUP_DAYS + MIN_EVAL_PAIRS:
        return EvaluationResult(
            available=False,
            reason=(
                f"insufficient_backtest_origins: only {len(eval_dates)} observed days "
                f"before cutoff {cutoff_date}."
            ),
            selected_model=None,
            selection_reason=None,
            points=[],
            backtest_summary=None,
        )

    candidate_origins = eval_dates[WARMUP_DAYS:]
    horizon_comparisons: list[HorizonBacktestComparison] = []
    horizon_points: list[ForecastPoint] = []
    mae_totals: dict[BaselineName, list[float]] = {"persistence": [], "rolling_7d_median": []}

    for h in horizons:
        pers_errors: list[tuple[float, float]] = []
        roll_errors: list[tuple[float, float]] = []
        pers_realized: list[tuple[dt.date, float]] = []
        roll_realized: list[tuple[dt.date, float]] = []
        pers_realized_ptr = 0
        roll_realized_ptr = 0
        pers_cov = 0
        roll_cov = 0
        pers_widths: list[float] = []
        roll_widths: list[float] = []

        for origin in candidate_origins:
            target_date = origin + dt.timedelta(days=h)
            actual = daily_prices.get(target_date)
            if actual is None:
                continue

            p_pers = predict_persistence(daily_prices, origin)
            p_roll = predict_rolling_7d_median(daily_prices, origin)

            # target_date = origin + h grows with origin, so advancing pointers stays causal.
            while (
                pers_realized_ptr < len(pers_realized)
                and pers_realized[pers_realized_ptr][0] <= origin
            ):
                pers_realized_ptr += 1
            pers_start = max(0, pers_realized_ptr - CALIBRATION_WINDOW)
            avail_pers = [err for _, err in pers_realized[pers_start:pers_realized_ptr]]
            if len(avail_pers) >= MIN_CALIBRATION_RESIDUALS:
                radius = _conformal_radius(avail_pers)
                lo, hi = _interval_bounds(p_pers, radius)
                pers_widths.append(hi - lo)
                if lo <= actual <= hi:
                    pers_cov += 1

            while (
                roll_realized_ptr < len(roll_realized)
                and roll_realized[roll_realized_ptr][0] <= origin
            ):
                roll_realized_ptr += 1
            roll_start = max(0, roll_realized_ptr - CALIBRATION_WINDOW)
            avail_roll = [err for _, err in roll_realized[roll_start:roll_realized_ptr]]
            if len(avail_roll) >= MIN_CALIBRATION_RESIDUALS:
                radius = _conformal_radius(avail_roll)
                lo, hi = _interval_bounds(p_roll, radius)
                roll_widths.append(hi - lo)
                if lo <= actual <= hi:
                    roll_cov += 1

            pers_errors.append((actual, p_pers))
            roll_errors.append((actual, p_roll))
            pers_realized.append((target_date, actual - p_pers))
            roll_realized.append((target_date, actual - p_roll))

        if len(pers_errors) < MIN_EVAL_PAIRS:
            return EvaluationResult(
                available=False,
                reason=(
                    f"insufficient_backtest_coverage: only {len(pers_errors)} non-interpolated "
                    f"target observations for h={h}d (< {MIN_EVAL_PAIRS} required)."
                ),
                selected_model=None,
                selection_reason=None,
                points=[],
                backtest_summary=None,
            )

        m_pers = _summarize_model(
            "persistence", pers_errors, pers_cov, pers_widths, len(candidate_origins)
        )
        m_roll = _summarize_model(
            "rolling_7d_median", roll_errors, roll_cov, roll_widths, len(candidate_origins)
        )

        # Prefer lower MAE; tie-break by lower RMSE, then persistence as simpler model.
        if (m_roll.mae, m_roll.rmse) < (m_pers.mae, m_pers.rmse):
            winner: BaselineName = "rolling_7d_median"
            winner_metrics = m_roll
            winner_residuals = [err for td, err in roll_realized if td <= cutoff_date][
                -CALIBRATION_WINDOW:
            ]
        else:
            winner = "persistence"
            winner_metrics = m_pers
            winner_residuals = [err for td, err in pers_realized if td <= cutoff_date][
                -CALIBRATION_WINDOW:
            ]

        if len(winner_residuals) < MIN_CALIBRATION_RESIDUALS:
            return EvaluationResult(
                available=False,
                reason=(
                    f"insufficient_calibration_errors: only {len(winner_residuals)} realized "
                    f"past errors for h={h}d (< {MIN_CALIBRATION_RESIDUALS} required)."
                ),
                selected_model=None,
                selection_reason=None,
                points=[],
                backtest_summary=None,
            )

        point_price = (
            predict_rolling_7d_median(daily_prices, cutoff_date)
            if winner == "rolling_7d_median"
            else predict_persistence(daily_prices, cutoff_date)
        )
        radius = _conformal_radius(winner_residuals)
        lo, hi = _interval_bounds(point_price, radius)
        half_width = round(radius, 2)

        mae_totals["persistence"].append(m_pers.mae)
        mae_totals["rolling_7d_median"].append(m_roll.mae)
        horizon_comparisons.append(
            HorizonBacktestComparison(
                horizon_days=h,
                selected_model=winner,
                persistence=m_pers,
                rolling_7d_median=m_roll,
            )
        )
        horizon_points.append(
            ForecastPoint(
                horizon_days=h,
                target_date=cutoff_date + dt.timedelta(days=h),
                point_price=round(point_price, 2),
                lower_price=lo,
                upper_price=hi,
                interval_half_width=half_width,
                selected_model=winner,
                backtest=winner_metrics,
            )
        )

    avg_pers = sum(mae_totals["persistence"]) / len(horizons)
    avg_roll = sum(mae_totals["rolling_7d_median"]) / len(horizons)
    overall_winner: BaselineName = "rolling_7d_median" if avg_roll < avg_pers else "persistence"
    selection_reason = (
        f"Selected {overall_winner} based on chronological backtest MAE "
        f"(avg MAE: persistence INR {avg_pers:.2f}/qtl vs "
        f"rolling_7d_median INR {avg_roll:.2f}/qtl); "
        "each horizon point uses its lowest-MAE baseline."
    )

    return EvaluationResult(
        available=True,
        reason=None,
        selected_model=overall_winner,
        selection_reason=selection_reason,
        points=horizon_points,
        backtest_summary=BacktestSummary(
            warmup_days=WARMUP_DAYS,
            calibration_window=CALIBRATION_WINDOW,
            horizons=horizon_comparisons,
        ),
    )
