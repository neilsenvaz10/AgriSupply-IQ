import { describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api/client';
import {
  MAX_VOICE_AUDIO_BYTES,
  detectSpeechLanguage,
  prepareSpeechText,
  stripMarkdownForSpeech,
  synthesizeVoice,
  transcribeVoice,
} from './voice';

const dummyClient = createApiClient({ baseUrl: 'http://localhost:4000', timeoutMs: 5000 });

describe('voice service helpers', () => {
  it('strips Markdown and code blocks cleanly and respects max length', () => {
    const text = '### Title\nUse **dry curing**.\n```js\nconsole.log(1);\n```\n- Keep airy';
    expect(stripMarkdownForSpeech(text)).toBe('Title Use dry curing. Keep airy');
    expect(prepareSpeechText('a'.repeat(3000)).length).toBeLessThanOrEqual(2400);
  });

  it('detects EN/HI/MR speech language without translating', () => {
    expect(detectSpeechLanguage('Potato prices are steady.', 'auto')).toBe('en');
    expect(detectSpeechLanguage('आलू का भाव स्थिर है।', 'auto')).toBe('hi');
    expect(detectSpeechLanguage('कांद्याचा भाव स्थिर आहे.', 'auto')).toBe('mr');
    expect(detectSpeechLanguage('Potato prices', 'mr')).toBe('mr');
  });
});

describe('transcribeVoice', () => {
  it('requires token and valid non-empty bounded blob', async () => {
    const blob = new Blob([new Uint8Array(16)], { type: 'audio/webm' });
    await expect(transcribeVoice(dummyClient, { blob, token: '' })).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      transcribeVoice(dummyClient, { blob: new Blob([], { type: 'audio/webm' }), token: 't' }),
    ).rejects.toMatchObject({ kind: 'parse' });
    await expect(
      transcribeVoice(dummyClient, {
        blob: new Blob([new Uint8Array(MAX_VOICE_AUDIO_BYTES + 1)], { type: 'audio/webm' }),
        token: 't',
      }),
    ).rejects.toMatchObject({ status: 413 });
  });

  it('sends multipart audio with Bearer token and parses response', async () => {
    /** @type {RequestInit | undefined} */
    let seen;
    const fetchImpl = vi.fn(async (url, init) => {
      expect(String(url)).toBe('http://localhost:4000/api/v1/copilot/voice/stt');
      seen = init;
      return new Response(
        JSON.stringify({
          data: {
            transcript: 'आलू का भाव',
            language: 'hi',
            language_code: 'hi-IN',
            language_probability: 0.99,
            model: 'saaras:v4',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const out = await transcribeVoice(dummyClient, {
      blob: new Blob([new Uint8Array(32)], { type: 'audio/webm;codecs=opus' }),
      language: 'hi',
      durationSec: 3.5,
      token: 'tok-123',
      fetchImpl: /** @type {any} */ (fetchImpl),
    });
    expect(seen).toBeDefined();
    const sent = /** @type {RequestInit} */ (seen);
    expect(/** @type {Record<string, string>} */ (sent.headers).Authorization).toBe(
      'Bearer tok-123',
    );
    expect(/** @type {FormData} */ (sent.body).get('language')).toBe('hi');
    expect(out.transcript).toBe('आलू का भाव');
    expect(out.language_code).toBe('hi-IN');
  });

  it('maps HTTP and abort errors to ApiError', async () => {
    const blob = new Blob([new Uint8Array(16)], { type: 'audio/webm' });
    await expect(
      transcribeVoice(dummyClient, {
        blob,
        token: 'tok',
        fetchImpl: /** @type {any} */ (vi.fn(async () => new Response('', { status: 429 }))),
      }),
    ).rejects.toMatchObject({ status: 429 });

    const controller = new AbortController();
    controller.abort();
    await expect(
      transcribeVoice(dummyClient, {
        blob,
        token: 'tok',
        signal: controller.signal,
        fetchImpl: /** @type {any} */ (
          vi.fn(async () => {
            throw new DOMException('aborted', 'AbortError');
          })
        ),
      }),
    ).rejects.toMatchObject({ kind: 'aborted' });
  });
});

describe('synthesizeVoice', () => {
  it('sends cleaned prose and matching language with Bearer token and returns Blob', async () => {
    /** @type {any} */
    let sentBody;
    const wavBytes = new Uint8Array(64);
    const fetchImpl = vi.fn(async (url, init) => {
      expect(String(url)).toBe('http://localhost:4000/api/v1/copilot/voice/tts');
      sentBody = JSON.parse(String(init.body));
      return new Response(wavBytes, {
        status: 200,
        headers: {
          'Content-Type': 'audio/wav',
          'X-Voice-Language': 'mr-IN',
          'X-Voice-Model': 'bulbul:v4-flash',
        },
      });
    });
    const out = await synthesizeVoice(dummyClient, {
      text: '**कांद्याचा** भाव स्थिर आहे.\n```ignored```',
      language: 'auto',
      token: 'tok-xyz',
      fetchImpl: /** @type {any} */ (fetchImpl),
    });
    expect(sentBody).toEqual({ text: 'कांद्याचा भाव स्थिर आहे.', language: 'mr' });
    expect(out.languageCode).toBe('mr-IN');
    expect(out.blob.size).toBe(64);
  });

  it('rejects missing auth, empty audio, and HTTP errors', async () => {
    await expect(synthesizeVoice(dummyClient, { text: 'Hello', token: '' })).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      synthesizeVoice(dummyClient, {
        text: 'Hello',
        token: 'tok',
        fetchImpl: /** @type {any} */ (
          vi.fn(async () => new Response(new Uint8Array(0), { status: 200 }))
        ),
      }),
    ).rejects.toMatchObject({ kind: 'parse' });
    await expect(
      synthesizeVoice(dummyClient, {
        text: 'Hello',
        token: 'tok',
        fetchImpl: /** @type {any} */ (vi.fn(async () => new Response('', { status: 503 }))),
      }),
    ).rejects.toMatchObject({ status: 503 });
  });
});
