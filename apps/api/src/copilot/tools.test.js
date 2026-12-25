import { describe, expect, it } from 'vitest';
import {
  ALLOWED_TOOL_NAMES,
  COPILOT_TOOLS,
  describeSelectedContext,
  executeCopilotTool,
  windowLabelled,
} from './tools.js';

const POTATO_ID = '00000000-0000-4000-8000-000000000050';
const M1 = '00000000-0000-4000-8000-000000000201';
const NOW = new Date('2026-12-24T12:00:00Z');

function mockPool() {
  return {
    async connect() {
      return {
        async query(sql) {
          const s = String(sql);
          if (/^(BEGIN|COMMIT|ROLLBACK|SET)/.test(s)) return { rows: [] };
          if (s.includes('FROM commodities WHERE lower(name)')) {
            return { rows: [{ id: POTATO_ID, name: 'Potato' }] };
          }
          if (s.includes('FROM commodities WHERE id')) {
            return { rows: [{ id: POTATO_ID, name: 'Potato' }] };
          }
          if (s.includes('FROM markets m') && s.includes('lower(m.name)')) {
            return { rows: [{ id: M1, name: 'Bowenpally', state_name: 'TELANGANA' }] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
}

describe('copilot read-only tool registry', () => {
  it('exposes only the five allow-listed read-only tools', () => {
    expect(COPILOT_TOOLS.map((t) => t.function.name)).toEqual([...ALLOWED_TOOL_NAMES]);
  });

  it('rejects disallowed tools, invalid UUIDs, unexpected arguments, and write attempts', async () => {
    const ctx = {
      pool: /** @type {any} */ (mockPool()),
      mlConfig: { mlServiceUrl: null, mlServiceTimeoutMs: 1000 },
      now: NOW,
    };
    await expect(
      executeCopilotTool('run_sql', { sql: 'DELETE FROM markets' }, ctx),
    ).rejects.toThrow(/Disallowed tool/i);
    await expect(
      executeCopilotTool('get_mandi_summary', { commodity_id: 'bad-id' }, ctx),
    ).rejects.toThrow(/Invalid UUID/i);
    await expect(
      executeCopilotTool('resolve_entities', { commodity_name: 'Potato', drop: true }, ctx),
    ).rejects.toThrow(/Unexpected tool argument/i);
    await expect(
      executeCopilotTool('compare_mandis', { commodity_id: POTATO_ID, market_ids: [M1] }, ctx),
    ).rejects.toThrow(/2 to 5/i);
  });

  it('resolves entities via parameterized read-only SQL', async () => {
    const out = await executeCopilotTool(
      'resolve_entities',
      { commodity_name: 'Potato', market_names: ['Bowenpally'] },
      {
        pool: /** @type {any} */ (mockPool()),
        mlConfig: { mlServiceUrl: null, mlServiceTimeoutMs: 1000 },
        now: NOW,
      },
    );
    expect(out.modelPayload).toEqual({
      commodity: { id: POTATO_ID, name: 'Potato' },
      state: null,
      markets: [{ id: M1, name: 'Bowenpally', state_name: 'TELANGANA' }],
    });
  });

  it('declares no constraints that Groq enforces before returning a tool call (live 400 tool_use_failed)', () => {
    const text = JSON.stringify(COPILOT_TOOLS);
    for (const banned of [
      '"minimum"',
      '"maximum"',
      '"minItems"',
      '"maxItems"',
      '"additionalProperties"',
    ]) {
      expect(text).not.toContain(banned);
    }
  });

  it('clamps an out-of-range window_days itself instead of relying on the schema', async () => {
    /** @type {any[][]} */
    const seen = [];
    const pool = {
      async connect() {
        return {
          async query(sql, params) {
            const s = String(sql);
            seen.push([s, params]);
            if (/^(BEGIN|COMMIT|ROLLBACK|SET)/.test(s)) return { rows: [] };
            if (s.includes('FROM commodities WHERE id')) {
              return { rows: [{ id: POTATO_ID, name: 'Potato', commodity_group: 'Vegetables' }] };
            }
            return { rows: [] };
          },
          release() {},
        };
      },
    };
    await executeCopilotTool(
      'get_mandi_summary',
      { commodity_id: POTATO_ID, window_days: 1 },
      {
        pool: /** @type {any} */ (pool),
        mlConfig: { mlServiceUrl: null, mlServiceTimeoutMs: 1000 },
        now: NOW,
      },
    ).catch(() => undefined);
    // 7 days before 2026-12-24 is the earliest lookback the server allows.
    const flat = JSON.stringify(seen);
    expect(flat).toContain('2026-12-17');
    expect(flat).not.toContain('2026-12-23"');
  });

  it('distinguishes single-day observed median from multi-day window median in windowLabelled', () => {
    const base = [{ kind: 'observed', label: 'Potato', sublabel: 'old', value: '₹1,500/qtl' }];

    const singleDay = windowLabelled(base, {
      first_observed_date: '2026-12-24',
      last_observed_date: '2026-12-24',
    });
    expect(singleDay[0].sublabel).toBe('Observed daily median (2026-12-24)');
    expect(singleDay[0].sublabel).not.toMatch(/not latest day/i);

    const multiDay = windowLabelled(base, {
      first_observed_date: '2025-12-25',
      last_observed_date: '2026-12-24',
    });
    expect(multiDay[0].sublabel).toBe('Window median (2025-12-25 to 2026-12-24) — not latest day');
    expect(multiDay[0].sublabel).not.toMatch(/today|latest price|latest observed/i);

    const missing = windowLabelled(base, {
      first_observed_date: null,
      last_observed_date: null,
    });
    expect(missing).toEqual(base);
  });

  it('sets window_summary.kind accurately for single-day vs multi-day get_mandi_summary results', async () => {
    function summaryPool(firstDate, lastDate) {
      return {
        async connect() {
          return {
            async query(sql) {
              const s = String(sql);
              if (/^(BEGIN|COMMIT|ROLLBACK|SET)/.test(s)) return { rows: [] };
              if (s.includes('FROM commodities WHERE id')) {
                return { rows: [{ id: POTATO_ID, name: 'Potato', commodity_group: 'Vegetables' }] };
              }
              if (s.includes('WITH base AS MATERIALIZED')) {
                return {
                  rows: [
                    {
                      payload: {
                        units: [
                          { price_currency: 'INR', price_unit: 'quintal', unit_basis: 'per_unit' },
                        ],
                        agg: {
                          observation_count: 2,
                          market_count: 1,
                          avg_modal_price: 1500,
                          min_price: 1400,
                          max_price: 1600,
                          first_observed_date: firstDate,
                          last_observed_date: lastDate,
                          historical_last_date: lastDate,
                          api_observation_count: 0,
                          api_last_date: null,
                        },
                        sources: [{ code: 'agmarknet', name: 'Agmarknet' }],
                        series: [
                          {
                            observed_date: lastDate,
                            avg_modal_price: 1500,
                            min_price: 1400,
                            max_price: 1600,
                            observation_count: 2,
                            market_count: 1,
                          },
                        ],
                      },
                    },
                  ],
                };
              }
              if (s.includes('WITH rep_candidates')) {
                return {
                  rows: [
                    {
                      market_id: M1,
                      observed_date: lastDate,
                      price_currency: 'INR',
                      price_unit: 'quintal',
                      unit_basis: 'per_unit',
                      modals: [1500],
                      mins: [1400],
                      maxs: [1600],
                      sql_daily_median: 1500,
                    },
                  ],
                };
              }
              return { rows: [] };
            },
            release() {},
          };
        },
      };
    }

    const ctxBase = {
      mlConfig: { mlServiceUrl: null, mlServiceTimeoutMs: 1000 },
      now: NOW,
    };
    const single = await executeCopilotTool(
      'get_mandi_summary',
      { commodity_id: POTATO_ID },
      { ...ctxBase, pool: /** @type {any} */ (summaryPool('2026-12-24', '2026-12-24')) },
    );
    expect(/** @type {any} */ (single.modelPayload).window_summary.kind).toBe(
      'single_day_observed_median',
    );
    expect(single.facts[0].sublabel).toBe('Observed daily median (2026-12-24)');

    const multi = await executeCopilotTool(
      'get_mandi_summary',
      { commodity_id: POTATO_ID },
      { ...ctxBase, pool: /** @type {any} */ (summaryPool('2026-12-10', '2026-12-24')) },
    );
    expect(/** @type {any} */ (multi.modelPayload).window_summary.kind).toBe(
      'median_over_window_not_latest_day',
    );
    expect(multi.facts[0].sublabel).toBe(
      'Window median (2026-12-10 to 2026-12-24) — not latest day',
    );
  });
});

/** A recording pool: `handler(sql, params)` returns the rows for each query. */
function recordingPool(handler) {
  const log = [];
  return {
    log,
    pool: /** @type {any} */ ({
      async connect() {
        return {
          async query(sql, params) {
            const text = String(sql);
            if (/^(BEGIN|COMMIT|ROLLBACK|SET)/.test(text)) return { rows: [] };
            log.push({ sql: text, params });
            return { rows: handler(text, params) ?? [] };
          },
          release() {},
        };
      },
    }),
  };
}

const MANDIS = [
  { id: 'm-a', name: 'Ahmedabad(Chimanbhai Patal Market Vasana)', state_name: 'GUJARAT' },
  { id: 'm-b', name: 'Ahmedabad(Naroda)', state_name: 'GUJARAT' },
  { id: 'm-c', name: 'Aarah', state_name: 'BIHAR' },
];
const toolCtx = (pool) => ({
  pool,
  mlConfig: { mlServiceUrl: null, mlServiceTimeoutMs: 1000 },
  now: NOW,
});

describe('resolve_entities name matching (D3)', () => {
  it('resolves a partial typed name to its single canonical mandi as a candidate, never silently', async () => {
    const { pool } = recordingPool((sql) =>
      sql.includes('lower(m.name)') ? [] : sql.includes('FROM markets m') ? MANDIS : [],
    );
    const out = await executeCopilotTool(
      'resolve_entities',
      { market_names: ['Ahmedabad Chimanbhai Patal'] },
      toolCtx(pool),
    );
    expect(/** @type {any} */ (out.modelPayload).markets).toEqual([]);
    expect(/** @type {any} */ (out.modelPayload).market_candidates).toEqual([
      {
        query: 'ahmedabad chimanbhai patal',
        ambiguous: false,
        match: 'contains_all_words',
        candidates: [MANDIS[0]],
      },
    ]);
  });

  it('flags several matching mandis as ambiguous and returns all of them (never picks one)', async () => {
    const { pool } = recordingPool((sql) =>
      sql.includes('lower(m.name)') ? [] : sql.includes('FROM markets m') ? MANDIS : [],
    );
    const out = await executeCopilotTool(
      'resolve_entities',
      { market_names: ['Ahmedabad'] },
      toolCtx(pool),
    );
    const cand = /** @type {any} */ (out.modelPayload).market_candidates[0];
    expect(cand.ambiguous).toBe(true);
    expect(cand.candidates.map((c) => c.id)).toEqual(['m-a', 'm-b']);
  });

  it('an exact name wins and triggers no broader search', async () => {
    const { pool, log } = recordingPool((sql) =>
      sql.includes('lower(m.name)') ? [MANDIS[2]] : [],
    );
    const out = await executeCopilotTool(
      'resolve_entities',
      { market_names: ['Aarah'] },
      toolCtx(pool),
    );
    expect(/** @type {any} */ (out.modelPayload).markets).toEqual([MANDIS[2]]);
    expect(/** @type {any} */ (out.modelPayload).market_candidates).toBeUndefined();
    expect(log.filter((q) => q.sql.includes('LIMIT 5000'))).toHaveLength(0);
  });

  it('misspellings return no candidates (no fuzzy matching)', async () => {
    const { pool } = recordingPool((sql) =>
      sql.includes('lower(m.name)') ? [] : sql.includes('FROM markets m') ? MANDIS : [],
    );
    const out = await executeCopilotTool(
      'resolve_entities',
      { market_names: ['Ahmedabd'] },
      toolCtx(pool),
    );
    expect(/** @type {any} */ (out.modelPayload).market_candidates ?? []).toEqual([]);
  });

  it('crop aliases map to the canonical crop through a parameterized exact lookup', async () => {
    const { pool, log } = recordingPool((sql) =>
      sql.includes('FROM commodities') ? [{ id: POTATO_ID, name: 'Potato' }] : [],
    );
    const out = await executeCopilotTool(
      'resolve_entities',
      { commodity_name: 'आलू' },
      toolCtx(pool),
    );
    expect(/** @type {any} */ (out.modelPayload).commodity).toEqual({
      id: POTATO_ID,
      name: 'Potato',
    });
    expect(log.find((q) => q.sql.includes('FROM commodities'))?.params).toEqual(['potato']);
  });
});

describe('describeSelectedContext (D3)', () => {
  it("returns canonical names in the farmer's own order and ignores unknown ids", async () => {
    const { pool } = recordingPool((sql) => {
      if (sql.includes('FROM commodities')) return [{ id: POTATO_ID, name: 'Potato' }];
      if (sql.includes('FROM states')) return [{ id: 's1', name: 'GUJARAT' }];
      if (sql.includes('FROM markets m')) return [MANDIS[2], MANDIS[0]];
      return [];
    });
    const out = await describeSelectedContext(pool, {
      commodity_id: POTATO_ID,
      state_id: 's1',
      market_ids: ['m-a', 'missing', 'm-c'],
    });
    expect(out.commodity).toEqual({ id: POTATO_ID, name: 'Potato' });
    expect(out.state).toEqual({ id: 's1', name: 'GUJARAT' });
    expect(out.markets.map((m) => m.id)).toEqual(['m-a', 'm-c']);
  });

  it('is read-only (parameterized SELECTs only) and never throws', async () => {
    const { pool, log } = recordingPool(() => []);
    await describeSelectedContext(pool, {
      commodity_id: POTATO_ID,
      state_id: null,
      market_ids: ['m-a'],
    });
    expect(log.every((q) => /^\s*SELECT/i.test(q.sql))).toBe(true);
    const failing = /** @type {any} */ ({
      connect: async () => {
        throw new Error('db down');
      },
    });
    await expect(
      describeSelectedContext(failing, { commodity_id: POTATO_ID, state_id: null, market_ids: [] }),
    ).resolves.toEqual({ commodity: null, state: null, markets: [] });
    await expect(
      describeSelectedContext(undefined, { commodity_id: null, state_id: null, market_ids: [] }),
    ).resolves.toEqual({ commodity: null, state: null, markets: [] });
  });
});
