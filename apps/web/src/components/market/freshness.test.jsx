import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FreshnessBadge, MandiObservationCard } from './historical';

const BASE_ROW = {
  id: '00000000-0000-4000-8000-000000000001',
  observed_date: '2026-12-21',
  commodity: { id: 'c1', name: 'Potato' },
  variety: { id: 'v1', label: 'Jyoti' },
  grade: 'FAQ',
  min_price: 1400,
  max_price: 1800,
  modal_price: 1600,
  price_currency: 'INR',
  price_unit: 'quintal',
  unit_basis: 'assumed_from_documentation',
  market: {
    id: 'm1',
    name: 'Lasalgaon',
    verification_status: 'unverified',
    district_status: 'resolved',
  },
  state: { id: 's1', name: 'MAHARASHTRA', mapping_status: 'resolved' },
  district: { id: 'd1', name: 'NASHIK' },
  source_labels: {
    state: 'Maharashtra',
    district: 'Nashik',
    market: 'Lasalgaon',
    commodity: 'Potato',
  },
  provenance: {
    source_code: 'ogd_mandi_daily_prices_api',
    source_file_id: 'f1',
    ingestion_run_id: 'r1',
    source_row_number: 4,
    is_historical_snapshot: false,
    is_synthetic: false,
    quality_status: 'accepted',
    quality_flags: [],
  },
};

describe('FreshnessBadge & MandiObservationCard', () => {
  it('distinguishes historical-archive-only, stale OGD cache, and recent OGD daily updates cleanly', () => {
    const { rerender } = render(<FreshnessBadge freshness={{ tier: 'historical_archive_only' }} />);
    expect(screen.getByText(/Historical files · not live/i)).toBeInTheDocument();

    rerender(
      <FreshnessBadge freshness={{ tier: 'stale_api_updates', api_last_date: '2026-12-01' }} />,
    );
    expect(screen.getByText(/Stale OGD cache · latest 1 Dec 2026 · not live/i)).toBeInTheDocument();

    rerender(
      <FreshnessBadge freshness={{ tier: 'fresh_api_updates', api_last_date: '2026-12-21' }} />,
    );
    expect(
      screen.getByText(/OGD daily updates · latest 21 Dec 2026 · not live/i),
    ).toBeInTheDocument();
  });

  it('distinguishes official government API batch rows from historical snapshot rows while keeping unverified market badges', () => {
    const { rerender } = render(<MandiObservationCard row={BASE_ROW} />);
    expect(
      screen.getByText(/official government API daily batch, not a live price/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Unverified market/i)).toBeInTheDocument();

    rerender(
      <MandiObservationCard
        row={{
          ...BASE_ROW,
          provenance: {
            ...BASE_ROW.provenance,
            source_code: 'mandi_daily_prices_historical',
            is_historical_snapshot: true,
          },
        }}
      />,
    );
    expect(screen.getByText(/historical record, not a live price/i)).toBeInTheDocument();
  });
});
