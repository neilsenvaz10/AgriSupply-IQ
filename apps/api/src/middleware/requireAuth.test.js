import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { InvalidTokenError } from '../auth/firebaseVerifier.js';
import { errorHandler } from './errorHandler.js';
import { MAX_TOKEN_LENGTH, requireAuth } from './requireAuth.js';
import { requestId } from './requestId.js';
import { silentLogger } from '../utils/logger.js';

const appWith = (verifyToken) => {
  const app = express();
  app.use(requestId);
  app.get('/private', requireAuth(verifyToken), (_req, res) => {
    res.json({ uid: res.locals['auth'].uid });
  });
  app.get('/public', (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler(silentLogger));
  return app;
};

describe('requireAuth', () => {
  it('lets a valid bearer token through and exposes only the verified uid', async () => {
    const verify = vi.fn(async () => ({ uid: 'farmer-9' }));
    const res = await request(appWith(verify))
      .get('/private')
      .set('Authorization', 'Bearer aaa.bbb.ccc');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ uid: 'farmer-9' });
    expect(verify).toHaveBeenCalledWith('aaa.bbb.ccc');
  });

  it.each([
    ['no header', undefined],
    ['wrong scheme', 'Basic abc'],
    ['no token', 'Bearer '],
    ['two tokens', 'Bearer a b'],
    ['lower-case scheme', 'bearer abc'],
    ['token with illegal characters', 'Bearer a<script>'],
  ])('answers 401 UNAUTHENTICATED for %s without calling the verifier', async (_n, header) => {
    const verify = vi.fn(async () => ({ uid: 'x' }));
    const req = request(appWith(verify)).get('/private');
    const res = await (header === undefined ? req : req.set('Authorization', header));
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(verify).not.toHaveBeenCalled();
  });

  it('refuses an oversized token unread', async () => {
    const verify = vi.fn(async () => ({ uid: 'x' }));
    const res = await request(appWith(verify))
      .get('/private')
      .set('Authorization', `Bearer ${'a'.repeat(MAX_TOKEN_LENGTH + 1)}`);
    expect(res.status).toBe(401);
    expect(verify).not.toHaveBeenCalled();
  });

  it('answers 401 with the same body for any token Firebase rejects (no oracle)', async () => {
    const verify = vi.fn(async () => {
      throw new InvalidTokenError();
    });
    const res = await request(appWith(verify)).get('/private').set('Authorization', 'Bearer a.b.c');
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({
      code: 'UNAUTHENTICATED',
      message: 'Sign in to use this feature.',
    });
  });

  it('answers 503 AUTH_UNAVAILABLE, never 401, when Firebase itself fails', async () => {
    const verify = vi.fn(async () => {
      throw new Error('firebase unavailable');
    });
    const res = await request(appWith(verify)).get('/private').set('Authorization', 'Bearer a.b.c');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AUTH_UNAVAILABLE');
  });

  it('fails closed (503) when sign-in is not configured, even with a token', async () => {
    const res = await request(appWith(undefined))
      .get('/private')
      .set('Authorization', 'Bearer a.b.c');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AUTH_UNAVAILABLE');
  });

  it('does not affect routes that do not use it', async () => {
    const res = await request(appWith(undefined)).get('/public');
    expect(res.status).toBe(200);
  });
});
