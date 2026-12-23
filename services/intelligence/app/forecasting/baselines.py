"""Causal baseline forecasters for daily mandi modal prices."""

from __future__ import annotations

import datetime as dt
import statistics


def predict_persistence(daily_prices: dict[dt.date, float], cutoff_date: dt.date) -> float:
    """Return the modal price observed on ``cutoff_date`` (last observed value)."""
    if cutoff_date in daily_prices:
        return daily_prices[cutoff_date]
    prior_dates = [d for d in daily_prices if d <= cutoff_date]
    if not prior_dates:
        raise ValueError("No observed price available on or before cutoff_date.")
    return daily_prices[max(prior_dates)]


def predict_rolling_7d_median(daily_prices: dict[dt.date, float], cutoff_date: dt.date) -> float:
    """Return the median of actual prices observed in ``[cutoff_date - 6 days, cutoff_date]``."""
    window_values: list[float] = []
    for offset in range(7):
        val = daily_prices.get(cutoff_date - dt.timedelta(days=offset))
        if val is not None:
            window_values.append(val)
    if not window_values:
        return predict_persistence(daily_prices, cutoff_date)
    return round(statistics.median(window_values), 2)
