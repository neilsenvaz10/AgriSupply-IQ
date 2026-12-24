"""Tests for ``POST /v1/forecast/mandi-modal`` forecasting, eligibility, gaps, outliers and PIs."""

from __future__ import annotations

import datetime as dt
import math

import pytest
from fastapi.testclient import TestClient


def _make_daily_series(
    *,
    num_days: int = 420,
    start_date: dt.date = dt.date(2024, 4, 1),
    base_price: float = 1500.0,
    price_fn: object | None = None,
    skip_dates: set[int] | None = None,
) -> list[dict[str, object]]:
    skip = skip_dates or set()
    rows: list[dict[str, object]] = []
    for i in range(num_days):
        if i in skip:
            continue
        obs_date = start_date + dt.timedelta(days=i)
        if callable(price_fn):
            price = float(price_fn(i))
        else:
            # Smooth bounded wave so persistence tracks gradual levels cleanly.
            price = round(base_price + 120.0 * math.sin(i / 40.0) + (i % 5) * 4.0, 2)
        rows.append(
            {
                "observed_date": obs_date.isoformat(),
                "modal_price": price,
                "price_currency": "INR",
                "price_unit": "quintal",
                "unit_basis": "assumed_from_documentation",
            }
        )
    return rows


def _base_payload(
    observations: list[dict[str, object]],
    *,
    commodity_name: str = "Potato",
    market_name: str = "Kalipur",
    horizons: list[int] | None = None,
    as_of_date: str | None = None,
) -> dict[str, object]:
    payload: dict[str, object] = {
        "commodity": {"name": commodity_name},
        "market": {
            "name": market_name,
            "state_name": "WEST BENGAL",
            "verification_status": "unverified",
            "district_status": "resolved",
        },
        "observations": observations,
    }
    if horizons is not None:
        payload["horizons"] = horizons
    if as_of_date is not None:
        payload["as_of_date"] = as_of_date
    return payload


def test_eligible_potato_market_forecasts_1_3_7_days_and_separates_actuals(
    client: TestClient,
) -> None:
    observations = _make_daily_series(num_days=420)

    response = client.post("/v1/forecast/mandi-modal", json=_base_payload(observations))

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "available"
    assert body["reason"] is None
    assert body["meta"]["is_live"] is False
    assert body["meta"]["data_status"] == "historical_snapshot"

    forecast = body["forecast"]
    assert forecast is not None
    assert forecast["is_live_forecast"] is False
    assert forecast["cutoff_date"] == body["actuals"]["last_observed_date"]
    assert forecast["selected_model"] == "persistence"
    assert [pt["horizon_days"] for pt in forecast["points"]] == [1, 3, 7]

    cutoff = dt.date.fromisoformat(forecast["cutoff_date"])
    for pt in forecast["points"]:
        assert dt.date.fromisoformat(pt["target_date"]) == cutoff + dt.timedelta(
            days=pt["horizon_days"]
        )
        assert pt["lower_price"] <= pt["point_price"] <= pt["upper_price"]
        assert pt["backtest"]["evaluated_count"] >= 30
        assert pt["backtest"]["mae"] >= 0
        assert pt["backtest"]["rmse"] >= pt["backtest"]["mae"]
        assert pt["backtest"]["wape_pct"] >= 0
        cov = pt["backtest"]["pi80_coverage_pct"]
        assert cov is not None
        assert 50.0 <= cov <= 100.0

    # Actuals stay strictly separate from predicted points.
    actual_dates = {item["observed_date"] for item in body["actuals"]["series"]}
    for pt in forecast["points"]:
        assert pt["target_date"] not in actual_dates


def test_best_baseline_selection_picks_rolling_median_on_noisy_mean_reverting_series(
    client: TestClient,
) -> None:
    # Incommensurate high-frequency daily jitter around 1,600 makes 7d median beat persistence.
    values = [
        round(
            1600.0
            + 140.0 * math.sin(i * 1.6180339)
            + 90.0 * math.cos(i * 2.4142135)
            + 70.0 * math.sin(i * 3.7320508),
            2,
        )
        for i in range(420)
    ]
    observations = _make_daily_series(
        num_days=420,
        price_fn=lambda i: values[i],
    )

    response = client.post("/v1/forecast/mandi-modal", json=_base_payload(observations))

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "available"
    forecast = body["forecast"]
    assert forecast["selected_model"] == "rolling_7d_median"

    for comp in forecast["backtest_summary"]["horizons"]:
        if comp["horizon_days"] in (1, 3, 7):
            assert comp["rolling_7d_median"]["mae"] < comp["persistence"]["mae"]
            assert comp["selected_model"] == "rolling_7d_median"


def test_causal_conformal_prediction_intervals_maintain_empirical_coverage(
    client: TestClient,
) -> None:
    # Bounded multi-scale oscillation + jitter mimics market regimes for 80% conformal calibration.
    values = [
        round(
            1650.0
            + 160.0 * math.sin(i / 60.0)
            + 45.0 * math.sin(i * 1.6180339)
            + 30.0 * math.cos(i * 2.4142135),
            2,
        )
        for i in range(500)
    ]
    observations = _make_daily_series(
        num_days=500,
        price_fn=lambda i: values[i],
    )

    response = client.post("/v1/forecast/mandi-modal", json=_base_payload(observations))

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "available"
    for comp in body["forecast"]["backtest_summary"]["horizons"]:
        winner = comp[comp["selected_model"]]
        assert winner["pi80_evaluated_count"] >= 200
        assert 74.0 <= winner["pi80_coverage_pct"] <= 90.0
        assert winner["pi80_mean_width"] > 0


def test_rejects_30_day_or_invalid_horizons_with_422_without_value_leak(
    client: TestClient,
) -> None:
    observations = _make_daily_series(num_days=10)

    response = client.post(
        "/v1/forecast/mandi-modal",
        headers={"X-Request-Id": "req-horizon-validation"},
        json=_base_payload(observations, horizons=[1, 7, 30]),
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert "30" not in response.text


@pytest.mark.parametrize("commodity_name", ["Tomato", "Rice", "Sweet Potato"])
def test_unsupported_commodity_returns_unavailable(client: TestClient, commodity_name: str) -> None:
    observations = _make_daily_series(num_days=420)

    response = client.post(
        "/v1/forecast/mandi-modal",
        json=_base_payload(observations, commodity_name=commodity_name, market_name="Pune(Manjri)"),
    )

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "unavailable"
    assert body["forecast"] is None
    assert "commodity_not_supported" in body["reason"]
    assert body["eligibility"]["supported_commodity"] is False


@pytest.mark.parametrize("commodity_name", ["Potato", "Onion", "Wheat", " wheat "])
def test_supported_commodities_are_forecast_under_the_same_eligibility_rules(
    client: TestClient, commodity_name: str
) -> None:
    """Onion and Wheat follow exactly the Potato rules: no commodity-specific shortcut."""
    observations = _make_daily_series(num_days=420)

    response = client.post(
        "/v1/forecast/mandi-modal",
        json=_base_payload(observations, commodity_name=commodity_name),
    )

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "available"
    assert body["eligibility"]["supported_commodity"] is True
    assert body["eligibility"]["min_observed_days_required"] == 365
    assert body["eligibility"]["min_coverage_ratio_required"] == 0.6
    assert body["eligibility"]["max_gap_days_allowed"] == 31
    assert body["forecast"]["is_live_forecast"] is False
    assert [p["horizon_days"] for p in body["forecast"]["points"]] == [1, 3, 7]


def test_onion_with_insufficient_history_is_still_unavailable(client: TestClient) -> None:
    observations = _make_daily_series(num_days=200)

    response = client.post(
        "/v1/forecast/mandi-modal",
        json=_base_payload(observations, commodity_name="Onion"),
    )

    body = response.json()
    assert body["status"] == "unavailable"
    assert body["eligibility"]["supported_commodity"] is True
    assert "insufficient_history" in body["reason"]


def test_missing_days_are_not_interpolated_and_excessive_gap_fails_eligibility(
    client: TestClient,
) -> None:
    # Create a 40-day outage inside a 420-day range (leaves 380 days, > 31d max gap).
    outage = set(range(200, 240))
    observations = _make_daily_series(num_days=420, skip_dates=outage)

    response = client.post("/v1/forecast/mandi-modal", json=_base_payload(observations))

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "unavailable"
    assert body["forecast"] is None
    assert body["eligibility"]["max_gap_days"] == 41
    assert "excessive_gap" in body["reason"]

    # Missing dates inside a small allowed gap (2 days) stay absent in actuals.
    small_gap = _make_daily_series(num_days=420, skip_dates={410, 411})
    ok_res = client.post("/v1/forecast/mandi-modal", json=_base_payload(small_gap)).json()
    assert ok_res["status"] == "available"
    returned_dates = {item["observed_date"] for item in ok_res["actuals"]["series"]}
    d_410 = (dt.date(2024, 4, 1) + dt.timedelta(days=410)).isoformat()
    d_411 = (dt.date(2024, 4, 1) + dt.timedelta(days=411)).isoformat()
    assert d_410 not in returned_dates
    assert d_411 not in returned_dates


def test_mixed_units_are_rejected_without_blending(client: TestClient) -> None:
    observations = _make_daily_series(num_days=400)
    observations[50]["price_unit"] = "kg"

    response = client.post("/v1/forecast/mandi-modal", json=_base_payload(observations))

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "unavailable"
    assert body["forecast"] is None
    assert body["eligibility"]["unit_consistent"] is False
    assert body["unit"]["unit_basis"] == "mixed"
    assert "mixed_units" in body["reason"]


def test_unit_scale_anomalies_and_non_positive_rows_are_screened_and_multi_row_days_take_median(
    client: TestClient,
) -> None:
    observations = _make_daily_series(num_days=420, price_fn=lambda _i: 1600.0)
    # Inject Rs./kg-like anomaly (<100), 20x spike (>15000), and null/non-positive rows.
    observations.append(
        {
            "observed_date": "2024-10-15",
            "modal_price": 22.0,
            "price_currency": "INR",
            "price_unit": "quintal",
            "unit_basis": "assumed_from_documentation",
        }
    )
    observations.append(
        {
            "observed_date": "2024-10-16",
            "modal_price": 32250.0,
            "price_currency": "INR",
            "price_unit": "quintal",
            "unit_basis": "assumed_from_documentation",
        }
    )
    observations.append(
        {
            "observed_date": "2024-10-17",
            "modal_price": None,
            "price_currency": "INR",
            "price_unit": "quintal",
            "unit_basis": "assumed_from_documentation",
        }
    )
    # Inject three varieties on the final day whose median is 1700.0 (mean would differ).
    last_day = observations[-4]["observed_date"]
    observations.extend(
        [
            {
                "observed_date": last_day,
                "modal_price": 1700.0,
                "variety_label": "Jyoti",
            },
            {
                "observed_date": last_day,
                "modal_price": 2100.0,
                "variety_label": "Chandramukhi",
            },
        ]
    )

    response = client.post("/v1/forecast/mandi-modal", json=_base_payload(observations))

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "available"
    assert body["eligibility"]["screened_unit_anomaly_rows"] == 2
    assert body["eligibility"]["excluded_non_positive_rows"] == 1
    assert body["actuals"]["series"][-1]["modal_price"] == 1700.0
    assert body["actuals"]["series"][-1]["raw_row_count"] == 3
    assert body["forecast"]["points"][0]["point_price"] == 1700.0


def test_as_of_date_prevents_future_target_leakage(client: TestClient) -> None:
    observations = _make_daily_series(num_days=450)
    cutoff = (dt.date(2024, 4, 1) + dt.timedelta(days=400)).isoformat()

    baseline_res = client.post(
        "/v1/forecast/mandi-modal",
        json=_base_payload(observations[:401], as_of_date=cutoff),
    ).json()

    # Corrupt observations strictly after `cutoff` dramatically; causal result must stay identical.
    tampered = list(observations)
    for row in tampered[401:]:
        row["modal_price"] = 14900.0

    tampered_res = client.post(
        "/v1/forecast/mandi-modal",
        json=_base_payload(tampered, as_of_date=cutoff),
    ).json()

    assert tampered_res["forecast"]["points"] == baseline_res["forecast"]["points"]
    assert (
        tampered_res["forecast"]["backtest_summary"]
        == (baseline_res["forecast"]["backtest_summary"])
    )
    assert tampered_res["actuals"] == baseline_res["actuals"]


def test_insufficient_history_returns_unavailable(client: TestClient) -> None:
    observations = _make_daily_series(num_days=200)

    response = client.post("/v1/forecast/mandi-modal", json=_base_payload(observations))

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "unavailable"
    assert body["forecast"] is None
    assert "insufficient_history" in body["reason"]


def test_isolated_recent_ogd_batch_preserves_historical_regime_eligibility(
    client: TestClient,
) -> None:
    historical = [
        {**row, "is_historical_snapshot": True}
        for row in _make_daily_series(start_date=dt.date(2024, 1, 1), num_days=400)
    ]
    # Add isolated OGD batch > 1 year later (2026-12-22); gap exceeds 31 days.
    historical.append(
        {
            "observed_date": "2026-12-22",
            "modal_price": 1950.0,
            "is_historical_snapshot": False,
        }
    )

    response = client.post("/v1/forecast/mandi-modal", json=_base_payload(historical))
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "available"
    assert body["eligibility"]["eligible"] is True
    assert body["eligibility"]["observed_days"] == 400
    assert body["eligibility"]["max_gap_days"] == 1
    assert body["eligibility"]["contiguous_regimes_count"] == 2
    assert body["eligibility"]["active_regime"] == "historical"
    assert body["forecast"]["regime"] == "historical"
    assert body["forecast"]["cutoff_date"] == "2025-02-03"
    assert body["forecast"]["dataset_last_observed_date"] == "2026-12-22"
    assert body["forecast"]["separated_recent_observed_days"] == 1
    assert any("Isolated recent OGD batch" in d for d in body["disclosures"])


def test_independent_qualifying_recent_regime_becomes_active(client: TestClient) -> None:
    historical = [
        {**row, "is_historical_snapshot": True}
        for row in _make_daily_series(start_date=dt.date(2023, 1, 1), num_days=380)
    ]
    recent = [
        {**row, "is_historical_snapshot": False}
        for row in _make_daily_series(start_date=dt.date(2025, 11, 1), num_days=370)
    ]

    response = client.post("/v1/forecast/mandi-modal", json=_base_payload(historical + recent))
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "available"
    assert body["eligibility"]["contiguous_regimes_count"] == 2
    assert body["eligibility"]["active_regime"] == "recent"
    assert body["forecast"]["regime"] == "recent"
    assert body["forecast"]["regime_start_date"] == "2025-11-01"
    assert body["forecast"]["cutoff_date"] == "2026-11-05"
    assert body["forecast"]["separated_recent_observed_days"] is None


def test_two_short_separated_regimes_still_fail_with_excessive_gap(client: TestClient) -> None:
    part_a = _make_daily_series(start_date=dt.date(2024, 1, 1), num_days=190)
    part_b = _make_daily_series(start_date=dt.date(2025, 6, 1), num_days=190)

    response = client.post("/v1/forecast/mandi-modal", json=_base_payload(part_a + part_b))
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "unavailable"
    assert "excessive_gap" in body["reason"]


def test_intraday_dispersion_flag_min_max_and_outlier_exclusion_before_spread(
    client: TestClient,
) -> None:
    observations = _make_daily_series(num_days=400, base_price=1500.0)
    day_high_disp = observations[-2]["observed_date"]
    day_clean = observations[-1]["observed_date"]

    # Day N-1: replace/augment with 2 valid lots having >20% modal spread ([1200, 1600] -> 33.33%)
    # plus one causal 0.20x outlier (100) that must be screened BEFORE median & spread computation.
    observations = [r for r in observations if r["observed_date"] not in {day_high_disp, day_clean}]
    observations.extend(
        [
            {
                "observed_date": day_high_disp,
                "modal_price": 1200.0,
                "min_price": 1100.0,
                "max_price": 1300.0,
            },
            {
                "observed_date": day_high_disp,
                "modal_price": 1600.0,
                "min_price": 1500.0,
                "max_price": 1750.0,
            },
            {
                "observed_date": day_high_disp,
                "modal_price": 100.0,
                "min_price": 100.0,
                "max_price": 1400.0,
            },
            # Final day N: <=20% spread ([1500, 1650] -> 10.0%) -> high_intraday_dispersion=False
            {
                "observed_date": day_clean,
                "modal_price": 1500.0,
                "min_price": 1450.0,
                "max_price": 1550.0,
            },
            {
                "observed_date": day_clean,
                "modal_price": 1650.0,
                "min_price": 1580.0,
                "max_price": 1700.0,
            },
        ]
    )

    response = client.post("/v1/forecast/mandi-modal", json=_base_payload(observations))
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "available"
    assert body["eligibility"]["min_observed_days_required"] == 365
    assert body["eligibility"]["min_coverage_ratio_required"] == 0.60
    assert body["eligibility"]["max_gap_days_allowed"] == 31

    pt_high = body["actuals"]["series"][-2]
    pt_low = body["actuals"]["series"][-1]
    assert pt_high == {
        "observed_date": day_high_disp,
        "modal_price": 1400.0,
        "raw_row_count": 2,
        "min_price": 1100.0,
        "max_price": 1750.0,
        "spread_pct": 33.33,
        "high_intraday_dispersion": True,
    }
    assert pt_low == {
        "observed_date": day_clean,
        "modal_price": 1575.0,
        "raw_row_count": 2,
        "min_price": 1450.0,
        "max_price": 1700.0,
        "spread_pct": 10.0,
        "high_intraday_dispersion": False,
    }


def test_decimal_half_up_rounding_and_screening_boundaries(client: TestClient) -> None:
    from decimal import Decimal

    from app.data_prep.mandi_series import _causal_unit_anomaly

    # Direct causal screening boundaries (no prior history vs exact unrounded Decimal reference).
    assert _causal_unit_anomaly(Decimal("99.99"), []) is True
    assert _causal_unit_anomaly(Decimal("99.999"), []) is True
    assert _causal_unit_anomaly(Decimal("100.00"), []) is False
    assert _causal_unit_anomaly(Decimal("15000.00"), []) is False
    assert _causal_unit_anomaly(Decimal("15000.001"), []) is True
    # Trailing unrounded Decimal median: 7 days of 600.655 -> 0.20x = 120.131
    # (120.13 < 120.131 is screened).
    prior_dec = [Decimal("600.655")] * 7
    assert _causal_unit_anomaly(Decimal("120.13"), prior_dec) is True
    assert _causal_unit_anomaly(Decimal("120.131"), prior_dec) is False
    assert _causal_unit_anomaly(Decimal("3003.275"), prior_dec) is False
    assert _causal_unit_anomaly(Decimal("3003.28"), prior_dec) is True

    # End-to-end daily median rounding parity fixtures
    # (PostgreSQL numeric / JS BigInt / Python Decimal, all ROUND_HALF_UP).
    observations = _make_daily_series(num_days=40, base_price=580.0)
    fixtures = [
        ("2025-05-01", [600.65, 600.66], 600.66),  # 600.655 even midpoint (Barabanki 2026-11-21)
        ("2025-05-02", [583.28, 583.29], 583.29),  # 583.285 even midpoint (Barabanki 2026-11-26)
        ("2025-05-03", [600.00, 600.655, 610.00], 600.66),  # odd count fractional .xx5
        ("2025-05-04", [580.00, 583.285, 590.00], 583.29),  # odd count fractional .xx5
        ("2025-05-05", [502.18, 502.18], 502.18),  # ordinary non-half-cent value
        ("2025-05-06", [504.78], 504.78),  # single ordinary fractional value
        ("2025-05-07", [100.00, 100.01], 100.01),  # 100.005 midpoint (below 0.20x of 580: screened)
    ]
    # The first 6 fixtures stay inside [0.20x, 5.0x] of the ~580 base.
    test_rows = [
        {"observed_date": d, "modal_price": p} for d, prices, _ in fixtures[:6] for p in prices
    ]
    resp = client.post("/v1/forecast/mandi-modal", json=_base_payload(observations + test_rows))
    assert resp.status_code == 200
    by_date = {pt["observed_date"]: pt["modal_price"] for pt in resp.json()["actuals"]["series"]}
    for d, _, expected in fixtures[:6]:
        assert by_date[d] == expected

    # Separate low-price series near the INR 100 plausible floor (avoiding 0.20x screening vs 580).
    low_rows = [
        {"observed_date": "2025-06-01", "modal_price": 100.00},
        {"observed_date": "2025-06-01", "modal_price": 100.01},
        {"observed_date": "2025-06-01", "modal_price": 99.99},  # excluded (< 100)
        {"observed_date": "2025-06-02", "modal_price": 100.07},
        {"observed_date": "2025-06-02", "modal_price": 100.08},
        {"observed_date": "2025-06-03", "modal_price": 100.10},
        {"observed_date": "2025-06-03", "modal_price": 100.11},
        {"observed_date": "2025-06-04", "modal_price": 100.004},
        {"observed_date": "2025-06-05", "modal_price": 15000.00},
        {"observed_date": "2025-06-05", "modal_price": 15000.01},  # excluded (> 15000)
    ]
    low_resp = client.post("/v1/forecast/mandi-modal", json=_base_payload(low_rows))
    assert low_resp.status_code == 200
    low_by_date = {
        pt["observed_date"]: pt["modal_price"] for pt in low_resp.json()["actuals"]["series"]
    }
    assert low_by_date["2025-06-01"] == 100.01
    assert low_by_date["2025-06-02"] == 100.08
    assert low_by_date["2025-06-03"] == 100.11
    assert low_by_date["2025-06-04"] == 100.0
    assert low_by_date["2025-06-05"] == 15000.0
    assert low_resp.json()["eligibility"]["screened_unit_anomaly_rows"] == 2
