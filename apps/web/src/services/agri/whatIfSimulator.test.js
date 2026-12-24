import { describe, expect, it } from 'vitest';
import {
  STALE_OBSERVATION_DAYS,
  buildForecastScenarios,
  computeObservedAgeDays,
  parseOptionalCost,
  parseQuantityQuintals,
  simulateWhatIf,
} from './whatIfSimulator';

const SAMPLE_FORECAST = {
  status: 'available',
  forecast: {
    cutoff_date: '2026-12-23',
    points: [
      {
        horizon_days: 1,
        target_date: '2026-12-24',
        point_price: 2010,
        lower_price: 1920,
        upper_price: 2100,
      },
      {
        horizon_days: 3,
        target_date: '2026-12-26',
        point_price: 2040,
        lower_price: 1900,
        upper_price: 2180,
      },
      {
        horizon_days: 7,
        target_date: '2026-12-30',
        point_price: 2080.5,
        lower_price: 1920.25,
        upper_price: 2240.75,
      },
    ],
  },
};

describe('whatIfSimulator pure calculations', () => {
  it('computes observed baseline with blank/zero costs accurately', () => {
    const out = simulateWhatIf({
      observedPricePerQtl: 2000,
      scenarioPricePerQtl: 2000,
      quantityText: '10',
      transportText: '',
      handlingText: '',
      otherFeesText: '',
      priceShiftPct: 0,
      storageLossPct: 0,
    });
    expect(out.ok).toBe(true);
    expect(out.hasEnteredCosts).toBe(false);
    expect(out.result).toMatchObject({
      quantityQtl: 10,
      effectiveQuantityQtl: 10,
      lostQuantityQtl: 0,
      effectivePricePerQtl: 2000,
      grossRevenueInr: 20_000,
      estimatedNetProceedsInr: 20_000,
      estimatedNetPerQtlInr: 2000,
      baselineGrossRevenueInr: 20_000,
      deltaFromBaselineInr: 0,
      deltaFromBaselinePct: 0,
    });
  });

  it('deducts multiple farmer-entered cost categories and computes delta vs observed baseline', () => {
    const out = simulateWhatIf({
      observedPricePerQtl: 2000,
      scenarioPricePerQtl: 2000,
      quantityText: '12',
      transportText: '120',
      handlingText: '30',
      otherFeesText: '25',
      priceShiftPct: 0,
      storageLossPct: 0,
    });
    expect(out.ok).toBe(true);
    expect(out.hasEnteredCosts).toBe(true);
    expect(out.result?.costs).toEqual({
      transportPerQtl: 120,
      handlingPerQtl: 30,
      otherFeesPerQtl: 25,
      transportCostInr: 1440,
      handlingCostInr: 360,
      otherFeesCostInr: 300,
      totalCostsInr: 2100,
    });
    expect(out.result?.grossRevenueInr).toBe(24_000);
    expect(out.result?.estimatedNetProceedsInr).toBe(21_900);
    expect(out.result?.estimatedNetPerQtlInr).toBe(1825);
    expect(out.result?.deltaFromBaselineInr).toBe(-2100);
    expect(out.result?.deltaFromBaselinePct).toBe(-8.75);
  });

  it('applies hypothetical storage loss and price shift together cleanly', () => {
    const out = simulateWhatIf({
      observedPricePerQtl: 1000,
      scenarioPricePerQtl: 1000,
      quantityText: '10',
      transportText: '50',
      priceShiftPct: 10,
      storageLossPct: 5,
    });
    expect(out.ok).toBe(true);
    expect(out.result?.effectivePricePerQtl).toBe(1100);
    expect(out.result?.effectiveQuantityQtl).toBe(9.5);
    expect(out.result?.lostQuantityQtl).toBe(0.5);
    expect(out.result?.grossRevenueInr).toBe(10_450);
    expect(out.result?.storageLossValueInr).toBe(550);
    expect(out.result?.costs.totalCostsInr).toBe(500);
    expect(out.result?.estimatedNetProceedsInr).toBe(9950);
    expect(out.result?.deltaFromBaselineInr).toBe(-50);
    expect(out.result?.deltaFromBaselinePct).toBe(-0.5);
  });

  it('builds +1d/+3d/+7d point, lower and upper forecast scenarios and evaluates them', () => {
    const scenarios = buildForecastScenarios(SAMPLE_FORECAST);
    expect(scenarios).toHaveLength(9);

    const pt7 = scenarios.find((s) => s.id === 'forecast_7d_point');
    const lo7 = scenarios.find((s) => s.id === 'forecast_7d_lower');
    const hi7 = scenarios.find((s) => s.id === 'forecast_7d_upper');
    expect(pt7?.pricePerQtl).toBe(2080.5);
    expect(lo7?.pricePerQtl).toBe(1920.25);
    expect(hi7?.pricePerQtl).toBe(2240.75);

    const loRun = simulateWhatIf({
      observedPricePerQtl: 2000,
      scenarioPricePerQtl: lo7?.pricePerQtl ?? null,
      quantityText: '10',
    });
    expect(loRun.ok).toBe(true);
    expect(loRun.result?.grossRevenueInr).toBe(19_202.5);
    expect(loRun.result?.deltaFromBaselineInr).toBe(-797.5);

    const hiRun = simulateWhatIf({
      observedPricePerQtl: 2000,
      scenarioPricePerQtl: hi7?.pricePerQtl ?? null,
      quantityText: '10',
    });
    expect(hiRun.ok).toBe(true);
    expect(hiRun.result?.grossRevenueInr).toBe(22_407.5);
    expect(hiRun.result?.deltaFromBaselineInr).toBe(2407.5);

    expect(buildForecastScenarios({ status: 'unavailable', forecast: null })).toEqual([]);
    expect(buildForecastScenarios(null)).toEqual([]);
  });

  it('fails closed on missing baseline price, negative/invalid costs, invalid quantity, and out-of-range sliders', () => {
    const missing = simulateWhatIf({
      observedPricePerQtl: null,
      scenarioPricePerQtl: null,
      quantityText: '10',
    });
    expect(missing.ok).toBe(false);
    expect(missing.missingBaseline).toBe(true);

    const bad = simulateWhatIf({
      observedPricePerQtl: 2000,
      scenarioPricePerQtl: 2000,
      quantityText: '-5',
      transportText: '-10',
      handlingText: 'abc',
      otherFeesText: '9999',
      priceShiftPct: 30,
      storageLossPct: 15,
    });
    expect(bad.ok).toBe(false);
    expect(bad.errors.length).toBeGreaterThanOrEqual(5);

    expect(parseQuantityQuintals('0').error).toMatch(/greater than 0/i);
    expect(parseOptionalCost('', 'Transport').value).toBe(0);
    expect(parseOptionalCost('-1', 'Transport').error).toMatch(/negative/i);
  });

  it('computes observed age in whole UTC days and handles invalid or future dates safely', () => {
    const now = new Date('2026-12-24T10:00:00Z');
    expect(STALE_OBSERVATION_DAYS).toBe(60);
    expect(computeObservedAgeDays('2026-12-23', now)).toBe(1);
    expect(computeObservedAgeDays('2026-10-25', now)).toBe(60);
    expect(computeObservedAgeDays('2026-10-24', now)).toBe(61);
    expect(computeObservedAgeDays('2026-12-25', now)).toBeNull();
    expect(computeObservedAgeDays('not-a-date', now)).toBeNull();
    expect(computeObservedAgeDays(null, now)).toBeNull();
  });
});
