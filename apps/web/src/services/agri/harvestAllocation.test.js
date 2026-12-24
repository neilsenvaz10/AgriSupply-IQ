import { describe, expect, it } from 'vitest';
import {
  computeAllocationPlan,
  computeAllocationWeights,
  distributePercentages,
  rebalancePercentages,
} from './harvestAllocation';

const makeItem = (id, name, price, date = '2026-12-23', spreadPct = 5, quotes = 2) => ({
  market: { id, name, state: { name: 'TELANGANA' }, district: { name: 'HYDERABAD' } },
  latest_price:
    price === null
      ? null
      : {
          representative_modal_price: price,
          observed_date: date,
          spread_pct: spreadPct,
          high_intraday_dispersion: spreadPct > 20,
          quote_count: quotes,
        },
});

const makeForecast = (cutoffDate, h, point, lower, upper) => ({
  status: 'available',
  forecast: {
    cutoff_date: cutoffDate,
    points: [
      {
        horizon_days: h,
        target_date: '2026-12-30',
        point_price: point,
        lower_price: lower,
        upper_price: upper,
      },
    ],
  },
});

const NOW = new Date('2026-12-24T10:00:00Z');

describe('harvestAllocation pure engine', () => {
  it('distributes percentages summing to exactly 100 with largest-remainder rounding and caps', () => {
    const even3 = distributePercentages(
      [
        { id: 'a', score: 1 },
        { id: 'b', score: 1 },
        { id: 'c', score: 1 },
      ],
      { targetSum: 100, cap: 100 },
    );
    expect(even3.a + even3.b + even3.c).toBe(100);
    expect(
      Math.max(even3.a, even3.b, even3.c) - Math.min(even3.a, even3.b, even3.c),
    ).toBeLessThanOrEqual(1);

    const capped = distributePercentages(
      [
        { id: 'a', score: 90 },
        { id: 'b', score: 10 },
      ],
      { targetSum: 100, cap: 50 },
    );
    expect(capped).toEqual({ a: 50, b: 50 });
  });

  it('implements Conservative, Balanced and Aggressive strategies transparently', () => {
    const items = [
      { marketId: 'm1', netPricePerQtl: 2000, conservativeScore: 1900, spreadPct: 5, ageDays: 1 },
      { marketId: 'm2', netPricePerQtl: 1200, conservativeScore: 1100, spreadPct: 5, ageDays: 1 },
      { marketId: 'm3', netPricePerQtl: 1000, conservativeScore: 900, spreadPct: 40, ageDays: 90 },
    ];
    const cons = computeAllocationWeights(items, 'conservative').pctById;
    expect(cons.m1).toBeLessThanOrEqual(50);
    expect(cons.m1 + cons.m2 + cons.m3).toBe(100);
    expect(cons.m2).toBeGreaterThan(cons.m3);

    const bal = computeAllocationWeights(items, 'balanced').pctById;
    expect(bal.m1).toBeLessThanOrEqual(65);
    expect(bal.m1 + bal.m2 + bal.m3).toBe(100);

    const agg = computeAllocationWeights(items, 'aggressive').pctById;
    expect(agg).toEqual({ m1: 100, m2: 0, m3: 0 });
  });

  it('conserves exact harvest quantity including repeating decimal splits', () => {
    const plan = computeAllocationPlan({
      items: [
        makeItem('m1', 'Bowenpally', 1500),
        makeItem('m2', 'Gudimalkapur', 1500),
        makeItem('m3', 'Warangal', 1500),
      ],
      costsByMarket: {},
      quantityText: '10.3333',
      strategy: 'balanced',
      priceBasis: 'observed',
      now: NOW,
    });
    expect(plan.ok).toBe(true);
    expect(plan.totalPct).toBe(100);
    const sumQtl = plan.rows.reduce((acc, r) => acc + Math.round(r.allocatedQtl * 10_000), 0);
    expect(sumQtl).toBe(103_333);
  });

  it('uses optional farmer-entered costs per mandi and compares against best single mandi', () => {
    const plan = computeAllocationPlan({
      items: [makeItem('m1', 'Mandi A', 2000), makeItem('m2', 'Mandi B', 1900)],
      costsByMarket: {
        m1: { transport: '300', handling: '0', otherFees: '0' }, // net 1700
        m2: { transport: '50', handling: '0', otherFees: '0' }, // net 1850 (better after costs!)
      },
      quantityText: '20',
      strategy: 'aggressive',
      priceBasis: 'observed',
      now: NOW,
    });
    expect(plan.ok).toBe(true);
    const m2 = plan.rows.find((r) => r.marketId === 'm2');
    expect(m2?.allocationPct).toBe(100);
    expect(plan.totalNetProceedsInr).toBe(37_000);
    expect(plan.bestSingleMandi?.marketId).toBe('m2');
    expect(plan.deltaVsBestSingleInr).toBe(0);
  });

  it('excludes missing-price mandis cleanly and falls back to observed when forecast is missing', () => {
    const plan = computeAllocationPlan({
      items: [
        makeItem('m1', 'With Forecast', 1500, '2026-12-23'),
        makeItem('m2', 'No Forecast', 1400, '2026-12-20'),
        makeItem('m3', 'No Price', null),
      ],
      costsByMarket: {},
      forecastsByMarket: {
        m1: makeForecast('2026-12-23', 7, 1700, 1550, 1850),
        m2: { status: 'unavailable', forecast: null },
      },
      quantityText: '10',
      strategy: 'balanced',
      priceBasis: 'forecast_7d',
      now: NOW,
    });
    expect(plan.ok).toBe(true);
    expect(plan.excludedCount).toBe(1);
    expect(plan.rows.find((r) => r.marketId === 'm3')?.allocationPct).toBe(0);
    expect(plan.rows.find((r) => r.marketId === 'm1')?.priceSource).toBe('ai_forecast');
    expect(plan.rows.find((r) => r.marketId === 'm1')?.activePricePerQtl).toBe(1700);
    expect(plan.rows.find((r) => r.marketId === 'm2')?.priceSource).toBe('historical_observed');
    expect(plan.rows.find((r) => r.marketId === 'm2')?.forecastFallback).toBe(true);
    expect(plan.hasDateMismatch).toBe(false); // 3d exactly, not >3d
  });

  it('flags >60d stale reports, >3d date mismatch, non-positive net prices, and invalid inputs', () => {
    const bad = computeAllocationPlan({
      items: [
        makeItem('m1', 'Old Mandi', 1000, '2025-06-11', 25),
        makeItem('m2', 'Recent Mandi', 1000, '2026-12-23', 5),
      ],
      costsByMarket: {
        m1: { transport: '1200' },
        m2: { transport: '1200' },
      },
      quantityText: '0',
      strategy: 'conservative',
      priceBasis: 'observed',
      now: NOW,
    });
    expect(bad.ok).toBe(false);
    expect(bad.quantityError).toMatch(/greater than 0/i);
    expect(bad.hasDateMismatch).toBe(true);
    expect(bad.rows.find((r) => r.marketId === 'm1')?.isStale).toBe(true);
    expect(bad.allNonPositive).toBe(true);
  });

  it('rebalances percentages cleanly when a slider changes', () => {
    const next = rebalancePercentages({ m1: 50, m2: 30, m3: 20 }, 'm1', 70, ['m1', 'm2', 'm3']);
    expect(next.m1).toBe(70);
    expect(next.m1 + next.m2 + next.m3).toBe(100);
    expect(next.m2).toBe(18);
    expect(next.m3).toBe(12);

    const onlyOne = rebalancePercentages({ m1: 100 }, 'm1', 40, ['m1']);
    expect(onlyOne).toEqual({ m1: 100 });
  });
});
