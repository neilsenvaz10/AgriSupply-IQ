"""Tests for ``POST /v1/forecast/mandi-modal`` forecasting, eligibility, gaps, outliers and PIs."""

from __future__ import annotations

import datetime as dt
import math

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


def test_non_potato_commodity_returns_unavailable(client: TestClient) -> None:
    observations = _make_daily_series(num_days=420)

    response = client.post(
        "/v1/forecast/mandi-modal",
        json=_base_payload(observations, commodity_name="Onion", market_name="Pune(Manjri)"),
    )

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "unavailable"
    assert body["forecast"] is None
    assert "commodity_not_supported" in body["reason"]
    assert body["eligibility"]["supported_commodity"] is False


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
