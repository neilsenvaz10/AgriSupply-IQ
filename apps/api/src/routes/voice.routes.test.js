import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { InvalidTokenError } from '../auth/firebaseVerifier.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { testConfig } from '../test/helpers.js';
import { silentLogger } from '../utils/logger.js';
import { MAX_VOICE_AUDIO_BYTES } from '../voice/sarvamClient.js';
import { createVoiceRouter } from './voice.routes.js';

function makeWav(payloadBytes = 64) {
  const buf = Buffer.alloc(44 + payloadBytes, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + payloadBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.write('data', 36, 'ascii');
  return buf;
}

const VALID_TOKEN = 'valid-firebase-token';
const verifyToken = async (token) => {
  if (token === VALID_TOKEN) return { uid: 'farmer-uid-1' };
  throw new InvalidTokenError();
};

/**
 * @param {{ sarvamApiKey?: string | null, verifier?: typeof verifyToken, sarvamFetchImpl?: typeof fetch }} [opts]
 */
function makeVoiceApp({
  sarvamApiKey = 'test-sarvam-key',
  verifier = verifyToken,
  sarvamFetchImpl,
} = {}) {
  const app = express();
  app.use('/api/v1/copilot/voice/tts', express.json({ limit: '16kb' }));
  app.use(
    '/api/v1',
    createVoiceRouter({
      config: { sarvamApiKey },
      verifyToken: verifier,
      ...(sarvamFetchImpl ? { sarvamFetchImpl } : {}),
    }),
  );
  app.use(errorHandler(silentLogger));
  return app;
}

describe('voice routes (/api/v1/copilot/voice/*)', () => {
  it('enforces Firebase authentication on both STT and TTS', async () => {
    const app = createApp(testConfig({ sarvamApiKey: 'test-sarvam-key' }), { verifyToken });

    await request(app).post('/api/v1/copilot/voice/stt').expect(401);
    await request(app)
      .post('/api/v1/copilot/voice/stt')
      .set('Authorization', 'Bearer bad')
      .expect(401);
    await request(app).post('/api/v1/copilot/voice/tts').send({ text: 'hello' }).expect(401);
    await request(app)
      .post('/api/v1/copilot/voice/tts')
      .set('Authorization', 'Bearer bad')
      .send({ text: 'hello' })
      .expect(401);

    const noAuthApp = createApp(testConfig({ sarvamApiKey: 'test-sarvam-key' }));
    await request(noAuthApp).post('/api/v1/copilot/voice/tts').send({ text: 'hello' }).expect(503);
  });

  it('allows POST and exposes voice headers in CORS preflight', async () => {
    const app = createApp(testConfig({ sarvamApiKey: 'test-sarvam-key' }), { verifyToken });
    const res = await request(app)
      .options('/api/v1/copilot/voice/tts')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'Authorization,Content-Type')
      .expect(204);
    expect(res.headers['access-control-allow-methods']).toContain('POST');
    expect(res.headers['access-control-expose-headers']).toContain('X-Voice-Language');
  });

  it('rejects requests when SARVAM_API_KEY is not configured', async () => {
    const app = makeVoiceApp({ sarvamApiKey: null });
    await request(app)
      .post('/api/v1/copilot/voice/tts')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .send({ text: 'hello' })
      .expect(503);
  });

  it('transcribes valid audio uploads via Saaras v4 and sets no-store', async () => {
    const sarvamFetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            transcript: 'कांद्याचा भाव सांगा',
            language_code: 'mr-IN',
            language_probability: 0.98,
          }),
          { status: 200 },
        ),
    );
    const app = makeVoiceApp({ sarvamFetchImpl: /** @type {any} */ (sarvamFetchImpl) });
    const res = await request(app)
      .post('/api/v1/copilot/voice/stt')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .field('language', 'mr')
      .field('duration_sec', '4.2')
      .attach('file', makeWav(), { filename: 'note.wav', contentType: 'audio/wav' })
      .expect(200);

    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toEqual({
      transcript: 'कांद्याचा भाव सांगा',
      language: 'mr',
      language_code: 'mr-IN',
      language_probability: 0.98,
      model: 'saaras:v4',
    });
  });

  it('rejects non-multipart, unsupported MIME, fake audio, >30s, and >1.5MB uploads', async () => {
    const app = makeVoiceApp();
    await request(app)
      .post('/api/v1/copilot/voice/stt')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .send({ fake: true })
      .expect(415);

    await request(app)
      .post('/api/v1/copilot/voice/stt')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .attach('file', Buffer.from('hello'), { filename: 'a.txt', contentType: 'text/plain' })
      .expect(415);

    await request(app)
      .post('/api/v1/copilot/voice/stt')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .attach('file', Buffer.from('<html>not-audio</html>'), {
        filename: 'fake.wav',
        contentType: 'audio/wav',
      })
      .expect(400);

    await request(app)
      .post('/api/v1/copilot/voice/stt')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .field('duration_sec', '35')
      .attach('file', makeWav(), { filename: 'long.wav', contentType: 'audio/wav' })
      .expect(400);

    await request(app)
      .post('/api/v1/copilot/voice/stt')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .attach('file', makeWav(MAX_VOICE_AUDIO_BYTES + 1024), {
        filename: 'big.wav',
        contentType: 'audio/wav',
      })
      .expect(413);
  });

  it('synthesizes audio/wav via Bulbul v4 Flash and rejects bad TTS bodies', async () => {
    const wav = makeWav(128);
    const sarvamFetchImpl = vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      expect(body.text).toBe('प्याज का भाव स्थिर है।');
      expect(body.inputs).toBeUndefined();
      return new Response(JSON.stringify({ audios: [wav.toString('base64')] }), { status: 200 });
    });
    const app = makeVoiceApp({ sarvamFetchImpl: /** @type {any} */ (sarvamFetchImpl) });

    const res = await request(app)
      .post('/api/v1/copilot/voice/tts')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .send({ text: '**प्याज** का भाव स्थिर है।', language: 'hi' })
      .buffer(true)
      .parse((r, cb) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);

    expect(res.headers['content-type']).toMatch(/^audio\/wav/);
    expect(res.headers['x-voice-model']).toBe('bulbul:v4-flash');
    expect(res.headers['x-voice-language']).toBe('hi-IN');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.equals(wav)).toBe(true);

    await request(app)
      .post('/api/v1/copilot/voice/tts')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .send({ text: 'hello', extra: 'nope' })
      .expect(400);

    await request(app)
      .post('/api/v1/copilot/voice/tts')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .send({ text: '   ' })
      .expect(400);

    await request(app)
      .get('/api/v1/copilot/voice/tts')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .expect(405);
  });

  it('enforces per-farmer rate limiting on voice endpoints', async () => {
    const app = createApp(
      testConfig({
        sarvamApiKey: 'test-sarvam-key',
        rateLimit: {
          enabled: true,
          windowMs: 60_000,
          public: 100,
          forecast: 100,
          copilot: 100,
          probes: 100,
          profileIp: 100,
          profileRead: 100,
          profileWrite: 1,
          authFailures: 100,
          authFailureWindowMs: 60_000,
        },
      }),
      { verifyToken },
    );
    await request(app)
      .post('/api/v1/copilot/voice/tts')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .send({ text: '   ' })
      .expect(400);
    await request(app)
      .post('/api/v1/copilot/voice/tts')
      .set('Authorization', `Bearer ${VALID_TOKEN}`)
      .send({ text: '   ' })
      .expect(429);
  });
});
