import { describe, expect, it } from 'vitest';
import { computeComparisonRow, parseCostInput, sortComparisonRows } from './compareMandis';

const mkItem = (id, name, price, date, spread = 0) => ({
  market: {
    id,
    name,
    state: { id: 's1', name: 'STATE' },
    district: { id: 'd1', name: 'DIST' },
    district_status: 'resolved',
    verification_status: 'unverified',
  },
  latest_price:
    price === null
      ? null
      : {
          observed_date: date,
          representative_modal_price: price,
          min_price: price - 50,
          max_price: price + 50,
          quote_count: 2,
          spread_pct: spread,
          high_intraday_dispersion: spread > 20,
          price_currency: 'INR',
          price_unit: 'quintal',
          unit_basis: 'assumed_from_documentation',
          days_behind_newest: 0,
          stale_over_60d: false,
        },
});

describe('compareMandis pure helpers', () => {
  it('validates optional farmer-entered cost inputs without guessing defaults', () => {
    expect(parseCostInput('')).toEqual({ value: null, error: null });
    expect(parseCostInput('   ')).toEqual({ value: null, error: null });
    expect(parseCostInput('125.50')).toEqual({ value: 125.5, error: null });
    expect(parseCostInput('0')).toEqual({ value: 0, error: null });
    expect(parseCostInput('-10').error).toMatch(/negative/i);
    expect(parseCostInput('6000').error).toMatch(/exceed/i);
    expect(parseCostInput('abc').error).toMatch(/valid amount/i);
  });

  it('computes net indicative price exactly and leaves blank costs distinct from zero', () => {
    const base = mkItem('m1', 'Alpha', 2000.5, '2026-12-23');
    const noCosts = computeComparisonRow(base, {});
    expect(noCosts.hasEnteredCosts).toBe(false);
    expect(noCosts.totalEnteredCosts).toBeNull();
    expect(noCosts.netPrice).toBe(2000.5);

    const withCosts = computeComparisonRow(base, { transport: '120.25', marketFee: '30.10' });
    expect(withCosts.hasEnteredCosts).toBe(true);
    expect(withCosts.totalEnteredCosts).toBe(150.35);
    expect(withCosts.netPrice).toBe(1850.15);

    const bad = computeComparisonRow(base, { transport: '-5' });
    expect(bad.costError).toMatch(/negative/i);
    expect(bad.netPrice).toBeNull();

    const missing = computeComparisonRow(mkItem('m2', 'Empty', null, ''), { transport: '50' });
    expect(missing.grossPrice).toBeNull();
    expect(missing.netPrice).toBeNull();
  });

  it('flips ranking when entered transport cost makes a higher-gross mandi worse, keeping unpriced last', () => {
    const rLow = computeComparisonRow(mkItem('m1', 'Near', 1900, '2026-12-22', 5), {
      transport: '50',
    });
    const rHigh = computeComparisonRow(mkItem('m2', 'Far', 2000, '2026-12-23', 25), {
      transport: '250',
    });
    const rNone = computeComparisonRow(mkItem('m3', 'Missing', null, ''), {});

    expect(sortComparisonRows([rLow, rHigh, rNone], 'gross').map((r) => r.marketName)).toEqual([
      'Far',
      'Near',
      'Missing',
    ]);
    expect(sortComparisonRows([rLow, rHigh, rNone], 'net').map((r) => r.marketName)).toEqual([
      'Near',
      'Far',
      'Missing',
    ]);
    expect(sortComparisonRows([rLow, rHigh, rNone], 'newest').map((r) => r.marketName)).toEqual([
      'Far',
      'Near',
      'Missing',
    ]);
    expect(sortComparisonRows([rLow, rHigh, rNone], 'spread').map((r) => r.marketName)).toEqual([
      'Near',
      'Far',
      'Missing',
    ]);
  });
});
