import { describe, expect, it, vi } from 'vitest';
import {
  MAX_TTS_TEXT_LENGTH,
  SARVAM_STT_MODEL,
  SARVAM_TTS_MODEL,
  hasValidAudioSignature,
  mapBcp47ToLanguage,
  normalizeAudioMimeType,
  resolveTtsLanguageCode,
  stripMarkdownForSpeech,
  synthesizeSpeech,
  transcribeAudio,
} from './sarvamClient.js';

function makeWav(payloadBytes = 64) {
  const buf = Buffer.alloc(44 + payloadBytes, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + payloadBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.write('data', 36, 'ascii');
  return buf;
}

describe('sarvamClient helpers', () => {
  it('normalizes MIME types and strips codecs parameters', () => {
    expect(normalizeAudioMimeType('audio/webm;codecs=opus')).toBe('audio/webm');
    expect(normalizeAudioMimeType(' AUDIO/OGG ; codecs=opus ')).toBe('audio/ogg');
    expect(normalizeAudioMimeType('')).toBe('');
  });

  it('validates real audio magic bytes and rejects spoofed text/HTML', () => {
    expect(hasValidAudioSignature(makeWav())).toBe(true);
    expect(
      hasValidAudioSignature(
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
      ),
    ).toBe(true);
    expect(hasValidAudioSignature(Buffer.from('OggS\x00\x02\x00\x00\x00\x00\x00\x00'))).toBe(true);
    expect(hasValidAudioSignature(Buffer.from('fLaC\x00\x00\x00\x22\x00\x00\x00\x00'))).toBe(true);
    expect(hasValidAudioSignature(Buffer.from('\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00'))).toBe(
      true,
    );
    expect(hasValidAudioSignature(Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00\x00\x00'))).toBe(
      true,
    );
    expect(hasValidAudioSignature(Buffer.from('<html>not audio</html>'))).toBe(false);
    expect(hasValidAudioSignature(Buffer.from('{"fake":true}'))).toBe(false);
    expect(hasValidAudioSignature(Buffer.from('short'))).toBe(false);
  });

  it('strips Markdown syntax and fenced code blocks without changing meaning', () => {
    const input = [
      '## Onion Storage',
      '',
      'Dry **curing** is essential. See [guide](https://example.com).',
      '```sql',
      'SELECT * FROM secrets;',
      '```',
      '- Use `ventilated` sheds',
      '1. Sort damaged bulbs',
    ].join('\n');
    const clean = stripMarkdownForSpeech(input);
    expect(clean).toBe(
      'Onion Storage Dry curing is essential. See guide. Use ventilated sheds Sort damaged bulbs',
    );
    expect(clean).not.toContain('**');
    expect(clean).not.toContain('```');
    expect(clean).not.toContain('SELECT');
    expect(clean).not.toContain('https://');
  });

  it('maps BCP-47 codes and detects EN/HI/MR speech language without translating', () => {
    expect(mapBcp47ToLanguage('hi-IN')).toBe('hi');
    expect(mapBcp47ToLanguage('mr-IN')).toBe('mr');
    expect(mapBcp47ToLanguage('en-IN')).toBe('en');
    expect(mapBcp47ToLanguage('ta-IN')).toBeNull();

    expect(resolveTtsLanguageCode('Onion prices stayed steady.', 'auto')).toBe('en-IN');
    expect(resolveTtsLanguageCode('प्याज के भाव स्थिर रहे।', 'auto')).toBe('hi-IN');
    expect(resolveTtsLanguageCode('कांद्याचा भाव स्थिर आहे.', 'auto')).toBe('mr-IN');
    expect(resolveTtsLanguageCode('Onion prices', 'hi')).toBe('hi-IN');
    expect(resolveTtsLanguageCode('Onion prices', 'mr')).toBe('mr-IN');
  });
});

describe('transcribeAudio', () => {
  it('posts multipart audio to saaras:v4 and returns transcript + detected language', async () => {
    let seenUrl = '';
    /** @type {RequestInit | undefined} */
    let seenInit;
    const fetchImpl = vi.fn(async (url, init) => {
      seenUrl = String(url);
      seenInit = init;
      return new Response(
        JSON.stringify({
          transcript: 'नमस्ते, आलू का भाव क्या है?',
          language_code: 'hi-IN',
          language_probability: 0.99,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const out = await transcribeAudio({
      apiKey: 'dummy-key',
      audioBuffer: makeWav(),
      mimeType: 'audio/wav',
      language: 'auto',
      fetchImpl: /** @type {any} */ (fetchImpl),
    });

    expect(seenUrl).toBe('https://api.sarvam.ai/speech-to-text');
    expect(
      /** @type {Record<string, string>} */ (seenInit?.headers ?? {})['api-subscription-key'],
    ).toBe('dummy-key');
    const body = /** @type {FormData} */ (seenInit?.body);
    expect(body.get('model')).toBe(SARVAM_STT_MODEL);
    expect(body.get('mode')).toBe('transcribe');
    expect(body.get('language_code')).toBeNull();
    expect(out).toEqual({
      transcript: 'नमस्ते, आलू का भाव क्या है?',
      language: 'hi',
      language_code: 'hi-IN',
      language_probability: 0.99,
      model: 'saaras:v4',
    });
  });

  it('sends explicit language_code for hi/mr/en and maps upstream errors safely', async () => {
    const fetchOk = vi.fn(async (_url, init) => {
      const form = /** @type {FormData} */ (init.body);
      expect(form.get('language_code')).toBe('mr-IN');
      return new Response(JSON.stringify({ transcript: 'कांदा भाव', language_code: 'mr-IN' }), {
        status: 200,
      });
    });
    const out = await transcribeAudio({
      apiKey: 'dummy',
      audioBuffer: makeWav(),
      mimeType: 'audio/wav',
      language: 'mr',
      fetchImpl: /** @type {any} */ (fetchOk),
    });
    expect(out.language).toBe('mr');

    await expect(
      transcribeAudio({
        apiKey: 'dummy',
        audioBuffer: makeWav(),
        mimeType: 'audio/wav',
        fetchImpl: /** @type {any} */ (vi.fn(async () => new Response('quota', { status: 429 }))),
      }),
    ).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });

    await expect(
      transcribeAudio({
        apiKey: 'dummy',
        audioBuffer: makeWav(),
        mimeType: 'audio/wav',
        fetchImpl: /** @type {any} */ (vi.fn(async () => new Response('bad key', { status: 401 }))),
      }),
    ).rejects.toMatchObject({ status: 503, code: 'VOICE_UNAVAILABLE' });

    await expect(
      transcribeAudio({
        apiKey: 'dummy',
        audioBuffer: makeWav(),
        mimeType: 'audio/wav',
        fetchImpl: /** @type {any} */ (
          vi.fn(async () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
          })
        ),
      }),
    ).rejects.toMatchObject({ status: 504, code: 'VOICE_TIMEOUT' });
  });
});

describe('synthesizeSpeech', () => {
  it('sends text ONLY (never inputs) to bulbul:v4-flash and decodes WAV audio', async () => {
    /** @type {any} */
    let sentBody;
    const wav = makeWav(128);
    const fetchImpl = vi.fn(async (url, init) => {
      expect(String(url)).toBe('https://api.sarvam.ai/text-to-speech');
      sentBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ audios: [wav.toString('base64')] }), { status: 200 });
    });

    const out = await synthesizeSpeech({
      apiKey: 'dummy-key',
      text: '**नमस्ते** `code` किसान भाई!',
      language: 'hi',
      fetchImpl: /** @type {any} */ (fetchImpl),
    });

    expect(sentBody).toEqual({
      text: 'नमस्ते code किसान भाई!',
      target_language_code: 'hi-IN',
      model: SARVAM_TTS_MODEL,
      speech_sample_rate: 22050,
    });
    expect(sentBody.inputs).toBeUndefined();
    expect(out.contentType).toBe('audio/wav');
    expect(out.language_code).toBe('hi-IN');
    expect(out.model).toBe('bulbul:v4-flash');
    expect(out.audioBuffer.equals(wav)).toBe(true);
  });

  it('rejects empty or oversized text and invalid upstream audio', async () => {
    await expect(
      synthesizeSpeech({ apiKey: 'dummy', text: '```only code```' }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      synthesizeSpeech({ apiKey: 'dummy', text: 'a'.repeat(MAX_TTS_TEXT_LENGTH + 1) }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      synthesizeSpeech({
        apiKey: 'dummy',
        text: 'Hello',
        fetchImpl: /** @type {any} */ (
          vi.fn(
            async () =>
              new Response(
                JSON.stringify({ audios: [Buffer.from('not-wav').toString('base64')] }),
                {
                  status: 200,
                },
              ),
          )
        ),
      }),
    ).rejects.toMatchObject({ status: 502, code: 'VOICE_PROVIDER_ERROR' });
  });
});
