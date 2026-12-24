import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_OGD_RESOURCE_ID,
  OgdConfigurationError,
  OgdFetchError,
  SECONDARY_OGD_RESOURCE_ID,
  buildOgdFilterParams,
  cleanOgdEndpointReference,
  fetchOgdMandiRecords,
  formatIsoToOgdDate,
  iterateIsoDateRange,
  normalizeOgdTimestamp,
  parseCliDateToIso,
  readOgdApiKey,
  redactOgdSecrets,
} from './ogdClient.js';

describe('ogdClient', () => {
  it('fails closed when DATA_GOV_IN_API_KEY is missing or blank', () => {
    expect(() => readOgdApiKey({})).toThrow(OgdConfigurationError);
    expect(() => readOgdApiKey({ DATA_GOV_IN_API_KEY: '   ' })).toThrow(OgdConfigurationError);
    expect(() => readOgdApiKey({ DATA_GOV_IN_API_KEY: 'bad key' })).toThrow(OgdConfigurationError);
    expect(readOgdApiKey({ DATA_GOV_IN_API_KEY: 'valid-sample-key' })).toBe('valid-sample-key');
  });

  it('builds credential-free endpoint references and rejects unsafe origins or UUIDs', () => {
    expect(cleanOgdEndpointReference()).toBe(
      `https://api.data.gov.in/resource/${DEFAULT_OGD_RESOURCE_ID}`,
    );
    expect(() => cleanOgdEndpointReference('not-a-uuid')).toThrow(OgdConfigurationError);
    expect(() =>
      cleanOgdEndpointReference(DEFAULT_OGD_RESOURCE_ID, 'http://api.data.gov.in'),
    ).toThrow(OgdConfigurationError);
    expect(() =>
      cleanOgdEndpointReference(DEFAULT_OGD_RESOURCE_ID, 'https://user:pass@api.data.gov.in'),
    ).toThrow(OgdConfigurationError);
  });

  it('redacts raw OGD keys and query secrets from error messages', () => {
    const fakeSecret = 'super-secret-ogd-key-9999';
    const msg = `GET https://api.data.gov.in/resource/${DEFAULT_OGD_RESOURCE_ID}?api-key=${fakeSecret}&limit=10 failed (${fakeSecret})`;
    const clean = redactOgdSecrets(msg, fakeSecret);
    expect(clean).not.toContain(fakeSecret);
    expect(clean).toContain('[redacted]');
  });

  it('normalizes epoch seconds, milliseconds, and ISO timestamps', () => {
    expect(normalizeOgdTimestamp(1766361600)).toBe('2025-12-22T00:00:00.000Z');
    expect(normalizeOgdTimestamp('1766361600000')).toBe('2025-12-22T00:00:00.000Z');
    expect(normalizeOgdTimestamp('2026-12-22T05:30:00Z')).toBe('2026-12-22T05:30:00.000Z');
    expect(normalizeOgdTimestamp('not-a-date')).toBeNull();
  });

  it('paginates through OGD JSON responses and collects source timestamps cleanly', async () => {
    const secret = 'test-only-key-abc';
    /** @type {string[]} */
    const seenUrls = [];
    const fetchImpl = vi.fn(async (url) => {
      const urlStr = String(url);
      seenUrls.push(urlStr);
      const u = new URL(urlStr);
      const offset = Number(u.searchParams.get('offset'));
      expect(u.searchParams.get('api-key')).toBe(secret);
      expect(u.searchParams.get('filters[state]')).toBe('Maharashtra');

      const records =
        offset === 0
          ? [
              { state: 'Maharashtra', market: 'M1', commodity: 'Potato', modal_price: '1200' },
              { state: 'Maharashtra', market: 'M2', commodity: 'Potato', modal_price: '1300' },
            ]
          : [{ state: 'Maharashtra', market: 'M3', commodity: 'Potato', modal_price: '1250' }];

      return new Response(
        JSON.stringify({
          title: 'Current Daily Price',
          created_date: '2026-12-21T00:00:00Z',
          updated_date: '2026-12-22T04:15:00Z',
          total: 3,
          count: records.length,
          limit: 2,
          offset,
          records,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const res = await fetchOgdMandiRecords({
      env: { DATA_GOV_IN_API_KEY: secret },
      limit: 2,
      maxPages: 5,
      filters: { state: 'Maharashtra' },
      fetchImpl: /** @type {any} */ (fetchImpl),
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(seenUrls[0]).toContain('offset=0');
    expect(seenUrls[1]).toContain('offset=2');
    expect(res.endpointReference).toBe(
      `https://api.data.gov.in/resource/${DEFAULT_OGD_RESOURCE_ID}`,
    );
    expect(res.endpointReference).not.toContain(secret);
    expect(res.pagesFetched).toBe(2);
    expect(res.totalReported).toBe(3);
    expect(res.sourceUpdatedAt).toBe('2026-12-22T04:15:00.000Z');
    expect(res.truncated).toBe(false);
    expect(res.records).toHaveLength(3);
  });

  it('retries 429 and 5xx cleanly and stops immediately on 403 or redirect without leaking key', async () => {
    const secret = 'ogd-secret-no-leak-77';
    let calls = 0;
    const flakyFetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
      }
      return new Response(
        JSON.stringify({ total: 1, records: [{ state: 'Maharashtra', market: 'M1' }] }),
        { status: 200 },
      );
    });

    const retried = await fetchOgdMandiRecords({
      env: { DATA_GOV_IN_API_KEY: secret },
      retryDelayMs: 1,
      fetchImpl: /** @type {any} */ (flakyFetch),
    });
    expect(retried.records).toHaveLength(1);
    expect(flakyFetch).toHaveBeenCalledTimes(2);

    const authFailFetch = vi.fn(async () => new Response('forbidden', { status: 403 }));
    await expect(
      fetchOgdMandiRecords({
        env: { DATA_GOV_IN_API_KEY: secret },
        maxRetries: 2,
        fetchImpl: /** @type {any} */ (authFailFetch),
      }),
    ).rejects.toThrow(OgdFetchError);
    expect(authFailFetch).toHaveBeenCalledTimes(1);

    const redirectFetch = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { location: 'https://evil.example' } }),
    );
    await expect(
      fetchOgdMandiRecords({
        env: { DATA_GOV_IN_API_KEY: secret },
        fetchImpl: /** @type {any} */ (redirectFetch),
      }),
    ).rejects.toThrow(/redirect HTTP 302/);
  });

  it('never leaks secret when underlying fetch throws an error containing the URL', async () => {
    const secret = 'never-expose-this-api-key';
    const throwingFetch = vi.fn(async (url) => {
      throw new Error(`network failure reaching ${url}`);
    });
    let caught = null;
    try {
      await fetchOgdMandiRecords({
        env: { DATA_GOV_IN_API_KEY: secret },
        maxRetries: 0,
        fetchImpl: /** @type {any} */ (throwingFetch),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OgdFetchError);
    expect(/** @type {Error} */ (caught).message).not.toContain(secret);
    expect(/** @type {Error} */ (caught).message).toContain('[redacted]');
  });

  it('uses Title-Case filter keys on secondary resource and blocks arrival_date on primary', () => {
    const primary = buildOgdFilterParams(DEFAULT_OGD_RESOURCE_ID, {
      commodity: 'Potato',
      state: 'Uttar Pradesh',
    });
    expect(primary.pairs).toEqual([
      ['filters[state]', 'Uttar Pradesh'],
      ['filters[commodity]', 'Potato'],
    ]);
    expect(() =>
      buildOgdFilterParams(DEFAULT_OGD_RESOURCE_ID, {
        commodity: 'Potato',
        arrivalDate: '2025-06-12',
      }),
    ).toThrow(OgdConfigurationError);

    const secondary = buildOgdFilterParams(SECONDARY_OGD_RESOURCE_ID, {
      state: 'Uttar Pradesh',
      district: 'Agra',
      market: 'Agra',
      commodity: 'Potato',
      arrivalDate: '2025-06-12',
    });
    expect(secondary.pairs).toEqual([
      ['filters[State]', 'Uttar Pradesh'],
      ['filters[District]', 'Agra'],
      ['filters[Market]', 'Agra'],
      ['filters[Commodity]', 'Potato'],
      ['filters[Arrival_Date]', '12/06/2025'],
    ]);
  });

  it('iterates inclusive UTC date ranges across leap years and month/year boundaries', () => {
    expect(parseCliDateToIso('12/06/2025')).toBe('2025-06-12');
    expect(formatIsoToOgdDate('2025-06-12')).toBe('12/06/2025');
    expect(iterateIsoDateRange('2024-02-28', '2024-03-01')).toEqual([
      '2024-02-28',
      '2024-02-29',
      '2024-03-01',
    ]);
    expect(iterateIsoDateRange('2025-02-28', '2025-03-01')).toEqual(['2025-02-28', '2025-03-01']);
    expect(iterateIsoDateRange('2025-12-30', '2026-01-02')).toEqual([
      '2025-12-30',
      '2025-12-31',
      '2026-01-01',
      '2026-01-02',
    ]);
    expect(() => iterateIsoDateRange('2025-02-29', '2025-03-01')).toThrow(OgdConfigurationError);
    expect(() => iterateIsoDateRange('2025-06-13', '2025-06-12')).toThrow(OgdConfigurationError);
  });

  it('fails closed on truncation, overlapping duplicate pages, empty mid-stream pages, and malformed payloads', async () => {
    const secret = 'ogd-truncation-secret';
    const truncatedFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            total: 5,
            records: [
              { Commodity: 'Potato', Market: 'M1' },
              { Commodity: 'Potato', Market: 'M2' },
            ],
          }),
          { status: 200 },
        ),
    );
    await expect(
      fetchOgdMandiRecords({
        env: { DATA_GOV_IN_API_KEY: secret },
        resourceId: SECONDARY_OGD_RESOURCE_ID,
        limit: 2,
        maxPages: 1,
        pageDelayMs: 0,
        fetchImpl: /** @type {any} */ (truncatedFetch),
      }),
    ).rejects.toMatchObject({ name: 'OgdFetchError', truncated: true });

    const partialAllowed = await fetchOgdMandiRecords({
      env: { DATA_GOV_IN_API_KEY: secret },
      resourceId: SECONDARY_OGD_RESOURCE_ID,
      limit: 2,
      maxPages: 1,
      pageDelayMs: 0,
      failOnTruncation: false,
      fetchImpl: /** @type {any} */ (truncatedFetch),
    });
    expect(partialAllowed.truncated).toBe(true);

    const overlapFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            total: 4,
            records: [
              {
                State: 'UP',
                District: 'Agra',
                Market: 'Agra',
                Commodity: 'Potato',
                Arrival_Date: '12/06/2025',
                Modal_Price: '1200',
              },
              {
                State: 'UP',
                District: 'Agra',
                Market: 'Agra',
                Commodity: 'Potato',
                Arrival_Date: '12/06/2025',
                Modal_Price: '1200',
              },
            ],
          }),
          { status: 200 },
        ),
    );
    await expect(
      fetchOgdMandiRecords({
        env: { DATA_GOV_IN_API_KEY: secret },
        resourceId: SECONDARY_OGD_RESOURCE_ID,
        limit: 2,
        maxPages: 5,
        pageDelayMs: 0,
        fetchImpl: /** @type {any} */ (overlapFetch),
      }),
    ).rejects.toMatchObject({ name: 'OgdFetchError', overlappingPage: true });

    const emptyMidFetch = vi.fn(async (url) => {
      const offset = Number(new URL(String(url)).searchParams.get('offset'));
      if (offset === 0) {
        return new Response(
          JSON.stringify({
            total: 3,
            records: [
              { Commodity: 'Potato', Market: 'M1', Arrival_Date: '12/06/2025' },
              { Commodity: 'Potato', Market: 'M2', Arrival_Date: '12/06/2025' },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ total: 3, records: [] }), { status: 200 });
    });
    await expect(
      fetchOgdMandiRecords({
        env: { DATA_GOV_IN_API_KEY: secret },
        resourceId: SECONDARY_OGD_RESOURCE_ID,
        limit: 2,
        maxPages: 5,
        pageDelayMs: 0,
        fetchImpl: /** @type {any} */ (emptyMidFetch),
      }),
    ).rejects.toThrow(/empty page at offset=2/i);

    const badJsonFetch = vi.fn(async () => new Response('not-json', { status: 200 }));
    await expect(
      fetchOgdMandiRecords({
        env: { DATA_GOV_IN_API_KEY: secret },
        maxRetries: 0,
        fetchImpl: /** @type {any} */ (badJsonFetch),
      }),
    ).rejects.toThrow(/JSON/i);
  });

  it('retries 5xx errors boundedly with delay and recovers cleanly', async () => {
    const secret = 'ogd-5xx-secret';
    let calls = 0;
    const serverFlakyFetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return new Response('gateway error', { status: 503 });
      return new Response(JSON.stringify({ total: 1, records: [{ Commodity: 'Potato' }] }), {
        status: 200,
      });
    });
    const res = await fetchOgdMandiRecords({
      env: { DATA_GOV_IN_API_KEY: secret },
      maxRetries: 1,
      retryDelayMs: 1,
      fetchImpl: /** @type {any} */ (serverFlakyFetch),
    });
    expect(serverFlakyFetch).toHaveBeenCalledTimes(2);
    expect(res.records).toHaveLength(1);
  });

  it('records source duplicates gracefully when a smaller terminal tail page repeats earlier records', async () => {
    const secret = 'ogd-tail-dup-secret';
    const tailDupFetch = vi.fn(async (url) => {
      const offset = Number(new URL(String(url)).searchParams.get('offset'));
      if (offset === 0) {
        return new Response(
          JSON.stringify({
            total: 3,
            records: [
              {
                State: 'UP',
                District: 'Agra',
                Market: 'M1',
                Commodity: 'Wheat',
                Arrival_Date: '17/03/2026',
                Modal_Price: '2400',
              },
              {
                State: 'UP',
                District: 'Agra',
                Market: 'M2',
                Commodity: 'Wheat',
                Arrival_Date: '17/03/2026',
                Modal_Price: '2450',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          total: 3,
          records: [
            {
              State: 'UP',
              District: 'Agra',
              Market: 'M1',
              Commodity: 'Wheat',
              Arrival_Date: '17/03/2026',
              Modal_Price: '2400',
            },
          ],
        }),
        { status: 200 },
      );
    });
    const res = await fetchOgdMandiRecords({
      env: { DATA_GOV_IN_API_KEY: secret },
      resourceId: SECONDARY_OGD_RESOURCE_ID,
      limit: 2,
      maxPages: 5,
      pageDelayMs: 0,
      fetchImpl: /** @type {any} */ (tailDupFetch),
    });
    expect(res.truncated).toBe(false);
    expect(res.pagesFetched).toBe(2);
    expect(res.duplicateRecordsInFetch).toBe(1);
    expect(res.records).toHaveLength(2);
  });
});
