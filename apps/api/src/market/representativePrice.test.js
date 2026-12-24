import { describe, expect, it } from 'vitest';
import {
  computeLatestRepresentativePrices,
  computeMarketDailySeries,
  computeSpreadPct,
  exactMedian,
  isCausalPriceAnomaly,
  summarizeMandiRepresentativeWindow,
} from './representativePrice.js';

describe('representativePrice (unified causal daily median specification)', () => {
  it('computes exact interpolated medians deterministically across odd, even, and shuffled inputs', () => {
    expect(exactMedian([])).toBeNull();
    expect(exactMedian([1500])).toBe(1500);
    expect(exactMedian([1500, 1000, 1100])).toBe(1100);
    expect(exactMedian([1150, 1000])).toBe(1075);
    expect(exactMedian([2240, 1240])).toBe(1740);
    // Non-integer average matching PostgreSQL PERCENTILE_CONT(0.5) & Python Decimal ROUND_HALF_UP
    expect(exactMedian([1001, 1002])).toBe(1001.5);
    // Explicit .xx5 half-cent regression fixtures (zero binary64 drift across JS/SQL/Python)
    expect(exactMedian([600.65, 600.66])).toBe(600.66);
    expect(exactMedian([583.28, 583.29])).toBe(583.29);
    expect(exactMedian([100.07, 100.08])).toBe(100.08);
    expect(exactMedian([100.1, 100.11])).toBe(100.11);
    expect(exactMedian([100.0, 100.01])).toBe(100.01);
    expect(exactMedian([1.0, 1.01])).toBe(1.01);
    expect(exactMedian([2.67, 2.68])).toBe(2.68);
    expect(exactMedian([15000.0, 15000.01])).toBe(15000.01);
    // Ordinary non-half-cent and single fractional fixtures
    expect(exactMedian([502.18, 502.18])).toBe(502.18);
    expect(exactMedian([504.78])).toBe(504.78);
    expect(exactMedian([100.004])).toBe(100);
    // Odd count with fractional midpoint element
    expect(exactMedian([580.0, 583.285, 590.0])).toBe(583.29);
    expect(exactMedian([600.0, 600.655, 610.0])).toBe(600.66);
    // Screening boundary checks (99.99 / 100 / 15000 / 15000.01)
    expect(isCausalPriceAnomaly(99.999, [])).toBe(true);
    expect(isCausalPriceAnomaly(100.0, [])).toBe(false);
    expect(isCausalPriceAnomaly(15000.0, [])).toBe(false);
    expect(isCausalPriceAnomaly(15000.001, [])).toBe(true);
  });

  it('computes intraday spread percentage cleanly and guards zero denominators', () => {
    expect(computeSpreadPct([])).toBeNull();
    expect(computeSpreadPct([1200])).toBe(0);
    expect(computeSpreadPct([1208, 1208])).toBe(0);
    expect(computeSpreadPct([1200, 1240])).toBe(3.33);
    expect(computeSpreadPct([1240, 2240])).toBe(80.65);
  });

  it('screens INR [100, 15000] bounds and causal 0.20x–5.0x scale anomalies with zero future leakage', () => {
    expect(isCausalPriceAnomaly(99.99, [])).toBe(true);
    expect(isCausalPriceAnomaly(15000.01, [])).toBe(true);
    expect(isCausalPriceAnomaly(100, [])).toBe(false); // within plausible bounds before history

    const history7 = [650, 660, 640, 655, 670, 645, 660]; // median ~655 -> 0.20x = 131
    expect(isCausalPriceAnomaly(100, history7)).toBe(true);
    expect(isCausalPriceAnomaly(600, history7)).toBe(false);
    expect(isCausalPriceAnomaly(4000, history7)).toBe(true); // > 5x

    // No future leakage check: adding future 5x shock or corrupting > cutoff_date cannot alter earlier days
    const base = [];
    for (let i = 0; i < 12; i += 1) {
      const day = `2025-08-${String(i + 1).padStart(2, '0')}`;
      base.push({
        market_id: 'm1',
        observed_date: day,
        modal_price: 650,
        min_price: 550,
        max_price: 750,
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
      });
    }
    // Conflict pair on day 10 like Neemuch Onion Stage 2E: valid 600 + outlier 100
    base.push({
      market_id: 'm1',
      observed_date: '2025-08-10',
      modal_price: 600,
      min_price: 300,
      max_price: 1436,
      price_currency: 'INR',
      price_unit: 'quintal',
      unit_basis: 'assumed_from_documentation',
    });
    base.push({
      market_id: 'm1',
      observed_date: '2025-08-10',
      modal_price: 100,
      min_price: 100,
      max_price: 1481,
      price_currency: 'INR',
      price_unit: 'quintal',
      unit_basis: 'assumed_from_documentation',
    });

    const cleanSeries = computeMarketDailySeries(base, '2025-08-12');
    const tampered = [
      ...base,
      {
        market_id: 'm1',
        observed_date: '2025-08-13',
        modal_price: 14500,
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
      },
      {
        market_id: 'm1',
        observed_date: '2025-08-14',
        modal_price: 14500,
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
      },
    ];
    const leakedCheckSeries = computeMarketDailySeries(tampered, '2025-08-12');
    expect(leakedCheckSeries).toEqual(cleanSeries);

    const day10 = cleanSeries.find((p) => p.observed_date === '2025-08-10');
    expect(day10).toMatchObject({
      representative_modal_price: 625, // median([650, 600]); outlier 100 excluded cleanly
      quote_count: 2,
      total_raw_quotes: 3,
      screened_outlier_count: 1,
      high_intraday_dispersion: false,
    });
  });

  it('resets the 30-day causal window across >31-day gaps (regime separation)', () => {
    const rows = [];
    for (let i = 0; i < 8; i += 1) {
      rows.push({
        market_id: 'm1',
        observed_date: `2025-05-${String(i + 1).padStart(2, '0')}`,
        modal_price: 1000,
        price_currency: 'INR',
        price_unit: 'quintal',
      });
    }
    // >31 days later, structural price level starts cleanly at 150 (would fail 0.20x * 1000 = 200 without gap reset)
    rows.push({
      market_id: 'm1',
      observed_date: '2025-06-20',
      modal_price: 150,
      price_currency: 'INR',
      price_unit: 'quintal',
    });
    const series = computeMarketDailySeries(rows);
    expect(series.at(-1)).toMatchObject({
      observed_date: '2025-06-20',
      representative_modal_price: 150,
      screened_outlier_count: 0,
    });
  });

  it('flags >20% intraday dispersion accurately only across valid quotes and handles empty/mixed inputs', () => {
    const summary = summarizeMandiRepresentativeWindow(
      [
        {
          market_id: 'm1',
          observed_date: '2025-06-27',
          modal_price: 2240,
          min_price: 2180,
          max_price: 2300,
          price_currency: 'INR',
          price_unit: 'quintal',
          unit_basis: 'assumed_from_documentation',
        },
        {
          market_id: 'm1',
          observed_date: '2025-06-27',
          modal_price: 1240,
          min_price: 1180,
          max_price: 1300,
          price_currency: 'INR',
          price_unit: 'quintal',
          unit_basis: 'assumed_from_documentation',
        },
        {
          market_id: 'm1',
          observed_date: '2025-06-28',
          modal_price: null,
          price_currency: 'INR',
          price_unit: 'quintal',
          unit_basis: 'assumed_from_documentation',
        },
      ],
      { from: '2025-06-27', to: '2025-06-28' },
    );
    expect(summary.summary).toMatchObject({
      representative_modal_price: 1740,
      representative_min_price: 1180,
      representative_max_price: 2300,
      quote_count: 2,
      high_dispersion_days: 1,
      max_intraday_spread_pct: 80.65,
      high_intraday_dispersion: true,
    });

    const mixed = summarizeMandiRepresentativeWindow(
      [
        {
          market_id: 'm1',
          observed_date: '2025-06-27',
          modal_price: 1200,
          price_currency: 'INR',
          price_unit: 'quintal',
        },
        {
          market_id: 'm1',
          observed_date: '2025-06-28',
          modal_price: 50,
          price_currency: 'INR',
          price_unit: 'unit',
        },
      ],
      { from: '2025-06-27', to: '2025-06-28' },
    );
    expect(mixed.summary.representative_modal_price).toBeNull();
    expect(mixed.summary.quote_count).toBe(0);

    const latestMap = computeLatestRepresentativePrices(
      [
        {
          market_id: 'm1',
          observed_date: '2025-06-27',
          modal_price: 50, // < 100 invalid
          price_currency: 'INR',
          price_unit: 'quintal',
        },
      ],
      new Map([['m1', '2025-06-27']]),
    );
    expect(latestMap.get('m1')).toMatchObject({
      modal_price: null,
      quote_count: 0,
      screened_outlier_count: 1,
      unavailable_reason: 'screened_as_outlier',
    });
  });
});
