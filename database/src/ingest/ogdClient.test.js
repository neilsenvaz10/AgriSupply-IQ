import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_OGD_RESOURCE_ID,
  OgdConfigurationError,
  OgdFetchError,
  cleanOgdEndpointReference,
  fetchOgdMandiRecords,
  normalizeOgdTimestamp,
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
});
