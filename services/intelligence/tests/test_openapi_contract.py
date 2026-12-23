"""The committed OpenAPI document must describe the code (see scripts/export_openapi.py)."""

from __future__ import annotations

import json

import pytest

from scripts import export_openapi


def test_committed_openapi_document_matches_the_code() -> None:
    if not export_openapi.TARGET.parent.exists():
        pytest.skip("docs/api is not part of this checkout (container build context)")
    committed = json.loads(export_openapi.TARGET.read_text(encoding="utf-8"))

    assert committed == export_openapi.build_document(), (
        "docs/api/intelligence.openapi.json is stale: run "
        "`python scripts/export_openapi.py` in services/intelligence"
    )


def test_operational_and_forecast_endpoints_are_documented() -> None:
    paths = export_openapi.build_document()["paths"]

    assert set(paths) >= {"/health", "/ready", "/v1/forecast/mandi-modal"}  # type: ignore[arg-type]
