import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LatestObservationCard } from './historical';

/**
 * The latest-price card must show the SAME representative daily price as the dashboard summary,
 * the forecast actuals and the API (a causal, anomaly-screened daily median over every quote of
 * that market and day), never one arbitrarily chosen raw row.
 */

const baseRow = {
  id: 'row-1',
  granularity: 'mandi_daily',
  observed_date: '2026-12-22',
  latest_observation_date: '2026-12-22',
  observations_on_latest_date: 4,
  market: {
    id: 'm1',
    name: 'Test Mandi',
    verification_status: 'unverified',
    district_status: 'resolved',
  },
  state: { id: 's1', name: 'GUJARAT', mapping_status: 'resolved' },
  district: { id: 'd1', name: 'AHMEDABAD' },
  commodity: { id: 'c1', name: 'Potato' },
  variety: { id: 'v1', label: 'Local' },
  grade: 'Medium',
  min_price: 550,
  max_price: 1950,
  modal_price: 1950, // one raw quote: must NOT be the headline price when a median exists
  price_currency: 'INR',
  price_unit: 'quintal',
  unit_basis: 'assumed_from_documentation',
  source_labels: { state: 'Gujarat', district: 'Ahmedabad', market: 'Test', commodity: 'Potato' },
  provenance: {
    source_code: 'ogd_mandi_daily_prices_api',
    source_row_number: 7,
    is_historical_snapshot: false,
    is_synthetic: false,
  },
};

const rep = {
  modal_price: 1275,
  min_price: 550,
  max_price: 1950,
  quote_count: 4,
  total_raw_quotes: 4,
  screened_outlier_count: 0,
  spread_pct: 254.55,
  high_intraday_dispersion: true,
  method: 'causal_screened_daily_median',
  unavailable_reason: null,
};

describe('LatestObservationCard representative price', () => {
  it('shows the daily median, the quote count and a >20% spread warning, not the raw row', () => {
    render(
      <LatestObservationCard
        row={{ ...baseRow, representative_price: rep }}
        referenceDate="2026-12-22"
      />,
    );
    expect(screen.getByText(/1,275/)).toBeInTheDocument();
    expect(screen.queryByText(/^₹\s?1,950$/)).toBeNull();
    const text = document.body.textContent ?? '';
    expect(text).toMatch(/Potato · all varieties and grades/);
    expect(text).not.toMatch(/Local|grade Medium/);
    expect(text).toMatch(/latest daily median modal price/);
    expect(text).toMatch(/median of 4 quotes/);
    expect(text).toMatch(/differ by more than 20% \(up to 254.55%\)/);
    expect(text).not.toMatch(/one is shown/);
  });

  it('shows no warning for a single quote and says "quote" in the singular', () => {
    render(
      <LatestObservationCard
        row={{
          ...baseRow,
          observations_on_latest_date: 1,
          representative_price: {
            ...rep,
            modal_price: 1800,
            quote_count: 1,
            spread_pct: 0,
            high_intraday_dispersion: false,
          },
        }}
        referenceDate="2026-12-22"
      />,
    );
    const text = document.body.textContent ?? '';
    expect(text).toMatch(/Potato · Local · grade Medium/);
    expect(text).toMatch(/median of 1 quote for this mandi/);
    expect(text).not.toMatch(/differ by more than 20%/);
  });

  it('falls back to the single recorded row, and says so, when no daily median exists', () => {
    render(
      <LatestObservationCard
        row={{
          ...baseRow,
          representative_price: {
            ...rep,
            modal_price: null,
            min_price: null,
            max_price: null,
            quote_count: 0,
            spread_pct: null,
            high_intraday_dispersion: false,
            unavailable_reason: 'screened_as_outlier',
          },
        }}
        referenceDate="2026-12-22"
      />,
    );
    const text = document.body.textContent ?? '';
    expect(text).toMatch(/daily median could not be computed/);
    expect(text).toMatch(/every quote failed the plausibility screening/);
    expect(text).toMatch(/1,950/);
  });

  it('keeps the old wording when the API sends no representative price', () => {
    render(<LatestObservationCard row={baseRow} referenceDate="2026-12-22" />);
    const text = document.body.textContent ?? '';
    expect(text).toMatch(/latest available modal price/);
    expect(text).toMatch(/one is shown/);
  });
});
