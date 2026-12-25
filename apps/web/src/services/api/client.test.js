import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './client';
import { ApiError } from './errors';

const asString = (data) => {
  if (typeof data !== 'string') throw new Error('expected a string');
  return data;
};

function jsonResponse(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

describe('createApiClient', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it('requests the joined URL and returns the parsed body', async () => {
    const fetchImpl = vi.fn(
      /** @type {typeof fetch} */ (() => Promise.resolve(jsonResponse('hello'))),
    );
    const client = createApiClient({ baseUrl: 'http://api.test', timeoutMs: 1000, fetchImpl });
    await expect(client.get('/health', { parse: asString })).resolves.toBe('hello');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://api.test/health');
  });
  it('rejects with kind "config" when no base URL is configured', async () => {
    const fetchImpl = vi.fn();
    const client = createApiClient({
      baseUrl: null,
      timeoutMs: 1000,
      fetchImpl: fetchImpl,
    });
    await expect(client.get('/health', { parse: asString })).rejects.toMatchObject({
      kind: 'config',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('rejects with kind "network" when the request cannot be completed', async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    const client = createApiClient({
      baseUrl: 'http://api.test',
      timeoutMs: 1000,
      fetchImpl: fetchImpl,
    });
    const error = await client.get('/health', { parse: asString }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'network' });
  });
  it('rejects with kind "http" and the status for non-2xx responses', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('nope', { status: 503 })));
    const client = createApiClient({
      baseUrl: 'http://api.test',
      timeoutMs: 1000,
      fetchImpl: fetchImpl,
    });
    await expect(client.get('/health', { parse: asString })).rejects.toMatchObject({
      kind: 'http',
      status: 503,
    });
  });
  it('rejects with kind "parse" for invalid JSON', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('<html>', { status: 200 })));
    const client = createApiClient({
      baseUrl: 'http://api.test',
      timeoutMs: 1000,
      fetchImpl: fetchImpl,
    });
    await expect(client.get('/health', { parse: asString })).rejects.toMatchObject({
      kind: 'parse',
    });
  });
  it('rejects with kind "parse" when the body fails validation', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(jsonResponse({ unexpected: true })));
    const client = createApiClient({
      baseUrl: 'http://api.test',
      timeoutMs: 1000,
      fetchImpl: fetchImpl,
    });
    await expect(client.get('/health', { parse: asString })).rejects.toMatchObject({
      kind: 'parse',
    });
  });
  it('rejects with kind "timeout" when the server does not answer in time', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        }),
    );
    const client = createApiClient({
      baseUrl: 'http://api.test',
      timeoutMs: 1000,
      fetchImpl: fetchImpl,
    });
    const assertion = expect(client.get('/health', { parse: asString })).rejects.toMatchObject({
      kind: 'timeout',
    });
    await vi.advanceTimersByTimeAsync(1001);
    await assertion;
  });
  it('rejects with kind "aborted" when the caller cancels', async () => {
    const fetchImpl = vi.fn(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        }),
    );
    const client = createApiClient({
      baseUrl: 'http://api.test',
      timeoutMs: 10_000,
      fetchImpl: fetchImpl,
    });
    const controller = new AbortController();
    const assertion = expect(
      client.get('/health', { parse: asString, signal: controller.signal }),
    ).rejects.toMatchObject({ kind: 'aborted' });
    controller.abort();
    await assertion;
  });
});

describe('createApiClient credentials and PUT (Milestone 13.1)', () => {
  const okFetch = () =>
    vi.fn(/** @type {typeof fetch} */ (() => Promise.resolve(jsonResponse('ok'))));
  const clientWith = (fetchImpl) =>
    createApiClient({ baseUrl: 'http://api.test', timeoutMs: 1000, fetchImpl });
  const initOf = (fetchImpl) => /** @type {RequestInit} */ (fetchImpl.mock.calls[0]?.[1]);

  it('sends no Authorization header unless a token is given (public requests carry no credential)', async () => {
    const fetchImpl = okFetch();
    await clientWith(fetchImpl).get('/api/v1/states', { parse: asString });
    expect(initOf(fetchImpl).headers).not.toHaveProperty('Authorization');
    expect(initOf(fetchImpl).method).toBe('GET');
    expect(initOf(fetchImpl).body).toBeUndefined();
  });

  it('sends the token as a Bearer credential when given', async () => {
    const fetchImpl = okFetch();
    await clientWith(fetchImpl).get('/api/v1/me', { parse: asString, token: 'abc.def.ghi' });
    expect(initOf(fetchImpl).headers).toMatchObject({ Authorization: 'Bearer abc.def.ghi' });
  });

  it('PUTs a JSON body with the right content type', async () => {
    const fetchImpl = okFetch();
    await clientWith(fetchImpl).put('/api/v1/me', {
      parse: asString,
      token: 't',
      body: { state_id: null },
    });
    const init = initOf(fetchImpl);
    expect(init.method).toBe('PUT');
    expect(init.body).toBe('{"state_id":null}');
    expect(init.headers).toMatchObject({
      'Content-Type': 'application/json',
      Authorization: 'Bearer t',
    });
  });

  it('never puts the token in an error message or the URL', async () => {
    const fetchImpl = vi.fn(
      /** @type {typeof fetch} */ (() => Promise.resolve(new Response('{}', { status: 401 }))),
    );
    const error = await clientWith(fetchImpl)
      .get('/api/v1/me', { parse: asString, token: 'secret-token-value' })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(401);
    expect(`${error.message} ${error.url}`).not.toContain('secret-token-value');
    expect(String(fetchImpl.mock.calls[0]?.[0])).not.toContain('secret-token-value');
  });

  it('honours a per-request timeoutMs override without changing the client default', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        }),
    );
    const client = createApiClient({
      baseUrl: 'http://api.test',
      timeoutMs: 1000,
      fetchImpl: /** @type {typeof fetch} */ (fetchImpl),
    });

    let settled = false;
    const req = client
      .post('/api/v1/copilot/ask', {
        body: { question: 'Potato?' },
        parse: asString,
        timeoutMs: 5000,
      })
      .catch((e) => {
        settled = true;
        return e;
      });
    await vi.advanceTimersByTimeAsync(1500);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(3600);
    const err = await req;
    expect(err).toMatchObject({ kind: 'timeout' });
    expect(err.message).toContain('5000 ms');

    // Invalid override falls back to client default (1000 ms).
    const fallbackReq = client.get('/health', { parse: asString, timeoutMs: 0 }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(1001);
    const fallbackErr = await fallbackReq;
    expect(fallbackErr).toMatchObject({ kind: 'timeout' });
    expect(fallbackErr.message).toContain('1000 ms');
  });
});
