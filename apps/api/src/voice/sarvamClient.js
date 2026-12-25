import { HttpError } from '../utils/httpError.js';

export const SARVAM_BASE_URL = 'https://api.sarvam.ai';
export const SARVAM_STT_MODEL = 'saaras:v4';
export const SARVAM_TTS_MODEL = 'bulbul:v4-flash';
export const MAX_VOICE_AUDIO_BYTES = 1_500_000;
export const MAX_VOICE_DURATION_SEC = 30;
export const MAX_TTS_TEXT_LENGTH = 2_400;
export const SARVAM_TIMEOUT_MS = 12_000;

export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/flac',
  'audio/aac',
]);

/** @type {Record<string, string>} */
const MIME_TO_EXT = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/flac': 'flac',
  'audio/aac': 'aac',
};

/** @type {Record<string, 'en' | 'hi' | 'mr'>} */
const BCP47_TO_LANG = {
  'en-IN': 'en',
  'en-US': 'en',
  'en-GB': 'en',
  'hi-IN': 'hi',
  'mr-IN': 'mr',
};

/** @type {Record<'en' | 'hi' | 'mr', string>} */
const LANG_TO_BCP47 = {
  en: 'en-IN',
  hi: 'hi-IN',
  mr: 'mr-IN',
};

const MARATHI_MARKERS =
  /(\u0933|(?<![\u0900-\u097F])(?:आहे|आहेत|नाही|करा|करावे|करावी|सांगा|तुमच्या|तुमचे|शेतकरी|कांदा|कांद्याचा|कांद्याच्या|मंड्या|मंड्यांच्या|बटाटा|गहू|अंदाज|भावाची|तुलना|साठवणीपूर्वी|होतो|पाहिजे)(?![\u0900-\u097F]))/u;
const DEVANAGARI_RE = /[\u0900-\u097F]/u;

/**
 * Strips `;codecs=...` parameters and lowercases a MIME type.
 * @param {string | null | undefined} raw
 * @returns {string}
 */
export function normalizeAudioMimeType(raw) {
  if (typeof raw !== 'string') return '';
  return (raw.split(';')[0] ?? '').trim().toLowerCase();
}

/**
 * Lightweight magic-byte check so non-audio payloads spoofed with an audio MIME type are rejected.
 * @param {Buffer} buf
 * @returns {boolean}
 */
export function hasValidAudioSignature(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  // WAV: RIFF....WAVE
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return true;
  }
  // WebM / Matroska EBML header: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return true;
  }
  // OGG: OggS
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') {
    return true;
  }
  // FLAC: fLaC
  if (buf.subarray(0, 4).toString('ascii') === 'fLaC') {
    return true;
  }
  // MP4 / M4A: ....ftyp
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return true;
  }
  // MP3 with ID3 tag
  if (buf.subarray(0, 3).toString('ascii') === 'ID3') {
    return true;
  }
  // MP3 MPEG frame sync (FF Ex / FF Fx) or AAC ADTS (FF F1 / FF F9)
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) {
    return true;
  }
  return false;
}

/**
 * Maps a Sarvam BCP-47 code to our UI language tag (`en` | `hi` | `mr`), or `null`.
 * @param {unknown} code
 * @returns {'en' | 'hi' | 'mr' | null}
 */
export function mapBcp47ToLanguage(code) {
  if (typeof code !== 'string') return null;
  const trimmed = code.trim();
  if (BCP47_TO_LANG[trimmed]) return BCP47_TO_LANG[trimmed];
  const prefix = trimmed.toLowerCase().split('-')[0];
  if (prefix === 'en' || prefix === 'hi' || prefix === 'mr') return prefix;
  return null;
}

/**
 * Chooses the BCP-47 target language for TTS without translating text.
 * Explicit `en`, `hi`, `mr` always win; `auto` detects from the text script & Marathi markers.
 *
 * @param {string} text
 * @param {'auto' | 'en' | 'hi' | 'mr'} [language]
 * @returns {string}
 */
export function resolveTtsLanguageCode(text, language = 'auto') {
  if (language === 'en' || language === 'hi' || language === 'mr') {
    return LANG_TO_BCP47[language];
  }
  if (!DEVANAGARI_RE.test(text)) return 'en-IN';
  if (MARATHI_MARKERS.test(text)) return 'mr-IN';
  return 'hi-IN';
}

/**
 * Removes Markdown syntax, fenced code blocks, inline code ticks, links and HTML tags so Bulbul
 * reads natural prose without altering the meaning of the answer.
 *
 * @param {string} raw
 * @returns {string}
 */
export function stripMarkdownForSpeech(raw) {
  return String(raw ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*_]{3,}\s*$/gm, ' ')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/_([^_\n]+)_/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Maps upstream Sarvam HTTP failures to safe, non-leaking HttpErrors.
 * @param {number} status
 * @param {'stt' | 'tts'} kind
 * @returns {HttpError}
 */
function mapSarvamHttpError(status, kind) {
  if (status === 401 || status === 403) {
    return new HttpError(503, 'VOICE_UNAVAILABLE', 'Voice service is not available right now.');
  }
  if (status === 429) {
    return new HttpError(
      429,
      'RATE_LIMITED',
      'Voice service is busy. Please wait a moment and try again.',
    );
  }
  if (status === 400 || status === 422) {
    return new HttpError(
      400,
      kind === 'stt' ? 'INVALID_AUDIO' : 'INVALID_PARAMETER',
      kind === 'stt'
        ? 'The audio recording could not be processed. Please record again.'
        : 'This text could not be converted to speech.',
    );
  }
  return new HttpError(502, 'VOICE_PROVIDER_ERROR', 'Could not reach the voice service right now.');
}

/**
 * Transcribes short spoken audio via Sarvam Saaras v4 (`POST /speech-to-text`).
 *
 * @param {{
 *   apiKey: string,
 *   audioBuffer: Buffer,
 *   mimeType: string,
 *   language?: 'auto' | 'en' | 'hi' | 'mr',
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 * }} args
 */
export async function transcribeAudio({
  apiKey,
  audioBuffer,
  mimeType,
  language = 'auto',
  fetchImpl = globalThis.fetch.bind(globalThis),
  timeoutMs = SARVAM_TIMEOUT_MS,
}) {
  const ext = MIME_TO_EXT[mimeType] ?? 'webm';
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audioBuffer)], { type: mimeType }), `audio.${ext}`);
  form.append('model', SARVAM_STT_MODEL);
  form.append('mode', 'transcribe');
  if (language === 'en' || language === 'hi' || language === 'mr') {
    form.append('language_code', LANG_TO_BCP47[language]);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(`${SARVAM_BASE_URL}/speech-to-text`, {
      method: 'POST',
      headers: { 'api-subscription-key': apiKey },
      body: form,
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new HttpError(504, 'VOICE_TIMEOUT', 'Voice transcription timed out. Please retry.');
    }
    throw new HttpError(
      502,
      'VOICE_PROVIDER_ERROR',
      'Could not reach the voice service right now.',
    );
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw mapSarvamHttpError(res.status, 'stt');
  }

  /** @type {Record<string, unknown>} */
  let body;
  try {
    body = /** @type {Record<string, unknown>} */ (await res.json());
  } catch {
    throw new HttpError(
      502,
      'VOICE_PROVIDER_ERROR',
      'Voice service returned an unreadable response.',
    );
  }

  const transcript = typeof body?.['transcript'] === 'string' ? body['transcript'].trim() : '';
  const languageCode =
    typeof body?.['language_code'] === 'string' ? body['language_code'].trim() : null;
  const languageProbability =
    typeof body?.['language_probability'] === 'number' &&
    Number.isFinite(body['language_probability'])
      ? body['language_probability']
      : null;

  return {
    transcript,
    language: mapBcp47ToLanguage(languageCode),
    language_code: languageCode,
    language_probability: languageProbability,
    model: SARVAM_STT_MODEL,
  };
}

/**
 * Synthesizes spoken audio via Sarvam Bulbul v4 Flash (`POST /text-to-speech`).
 * Sends `text` only (never both `text` and `inputs`, per Sarvam's documented requirement).
 *
 * @param {{
 *   apiKey: string,
 *   text: string,
 *   language?: 'auto' | 'en' | 'hi' | 'mr',
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 * }} args
 */
export async function synthesizeSpeech({
  apiKey,
  text,
  language = 'auto',
  fetchImpl = globalThis.fetch.bind(globalThis),
  timeoutMs = SARVAM_TIMEOUT_MS,
}) {
  const cleanText = stripMarkdownForSpeech(text);
  if (!cleanText) {
    throw new HttpError(400, 'INVALID_PARAMETER', 'There is no readable text to synthesize.');
  }
  if (cleanText.length > MAX_TTS_TEXT_LENGTH) {
    throw new HttpError(
      400,
      'INVALID_PARAMETER',
      `Text for speech must be ${MAX_TTS_TEXT_LENGTH} characters or fewer.`,
    );
  }
  const targetLanguageCode = resolveTtsLanguageCode(cleanText, language);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(`${SARVAM_BASE_URL}/text-to-speech`, {
      method: 'POST',
      headers: {
        'api-subscription-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text: cleanText,
        target_language_code: targetLanguageCode,
        model: SARVAM_TTS_MODEL,
        speech_sample_rate: 22050,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new HttpError(504, 'VOICE_TIMEOUT', 'Speech synthesis timed out. Please retry.');
    }
    throw new HttpError(
      502,
      'VOICE_PROVIDER_ERROR',
      'Could not reach the voice service right now.',
    );
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw mapSarvamHttpError(res.status, 'tts');
  }

  /** @type {Record<string, unknown>} */
  let body;
  try {
    body = /** @type {Record<string, unknown>} */ (await res.json());
  } catch {
    throw new HttpError(
      502,
      'VOICE_PROVIDER_ERROR',
      'Voice service returned an unreadable response.',
    );
  }

  const audios = body?.['audios'];
  const b64 = Array.isArray(audios) && typeof audios[0] === 'string' ? audios[0] : '';
  if (!b64) {
    throw new HttpError(502, 'VOICE_PROVIDER_ERROR', 'Voice service returned empty audio.');
  }
  const audioBuffer = Buffer.from(b64, 'base64');
  if (
    audioBuffer.length < 44 ||
    audioBuffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    audioBuffer.subarray(8, 12).toString('ascii') !== 'WAVE'
  ) {
    throw new HttpError(502, 'VOICE_PROVIDER_ERROR', 'Voice service returned invalid audio.');
  }

  return {
    audioBuffer,
    contentType: 'audio/wav',
    language_code: targetLanguageCode,
    model: SARVAM_TTS_MODEL,
  };
}
