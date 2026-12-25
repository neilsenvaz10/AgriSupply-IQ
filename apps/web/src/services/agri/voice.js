import { ApiError } from '../api/errors';

export const MAX_VOICE_DURATION_SEC = 30;
export const MAX_VOICE_AUDIO_BYTES = 1_500_000;
export const MAX_TTS_TEXT_LENGTH = 2_400;
export const VOICE_TIMEOUT_MS = 20_000;

const MARATHI_MARKERS =
  /(\u0933|(?<![\u0900-\u097F])(?:आहे|आहेत|नाही|करा|करावे|करावी|सांगा|तुमच्या|तुमचे|शेतकरी|कांदा|कांद्याचा|कांद्याच्या|मंड्या|मंड्यांच्या|बटाटा|गहू|अंदाज|भावाची|तुलना|साठवणीपूर्वी|होतो|पाहिजे)(?![\u0900-\u097F]))/u;
const DEVANAGARI_RE = /[\u0900-\u097F]/u;

const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
];

/** @type {Record<string, string>} */
const MIME_TO_EXT = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
};

/** @type {Record<string, string>} */
export const VOICE_LANGUAGE_LABELS = {
  en: 'English',
  hi: 'Hindi',
  mr: 'Marathi',
  'en-IN': 'English (en-IN)',
  'hi-IN': 'Hindi (hi-IN)',
  'mr-IN': 'Marathi (mr-IN)',
};

/**
 * Picks the best supported MediaRecorder MIME type for Chrome, Brave, Firefox, Edge, and Safari.
 * @returns {string}
 */
export function pickRecordingMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  for (const candidate of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return '';
}

/**
 * Strips Markdown syntax, code blocks, links, and HTML tags so spoken audio sounds natural without
 * altering the answer's meaning.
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
 * Picks speech language matching the Copilot answer (without translating it).
 * Explicit `en`/`hi`/`mr` always wins; `auto` inspects script and Marathi markers.
 *
 * @param {string} text
 * @param {'auto' | 'en' | 'hi' | 'mr'} [selectedLanguage]
 * @returns {'en' | 'hi' | 'mr'}
 */
export function detectSpeechLanguage(text, selectedLanguage = 'auto') {
  if (selectedLanguage === 'en' || selectedLanguage === 'hi' || selectedLanguage === 'mr') {
    return selectedLanguage;
  }
  if (!DEVANAGARI_RE.test(text)) return 'en';
  if (MARATHI_MARKERS.test(text)) return 'mr';
  return 'hi';
}

/**
 * Trims cleaned speech text safely under the backend/Sarvam character cap on a sentence/word edge.
 * @param {string} raw
 * @returns {string}
 */
export function prepareSpeechText(raw) {
  const cleaned = stripMarkdownForSpeech(raw);
  if (cleaned.length <= MAX_TTS_TEXT_LENGTH) return cleaned;
  const slice = cleaned.slice(0, MAX_TTS_TEXT_LENGTH);
  const stop = Math.max(slice.lastIndexOf('।'), slice.lastIndexOf('.'), slice.lastIndexOf(' '));
  return (stop > MAX_TTS_TEXT_LENGTH * 0.6 ? slice.slice(0, stop + 1) : slice).trim();
}

/**
 * @param {string | null} baseUrl
 * @param {string} path
 * @returns {string}
 */
function buildUrl(baseUrl, path) {
  if (baseUrl === null) {
    throw new ApiError('config', 'API base URL is not configured (VITE_API_BASE_URL).');
  }
  return `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
}

/**
 * @param {string} path
 * @param {AbortSignal | undefined} callerSignal
 * @param {number} timeoutMs
 */
function makeTimedController(path, callerSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    controller,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onAbort);
    },
    path,
  };
}

/**
 * Sends recorded audio to the authenticated `POST /api/v1/copilot/voice/stt` endpoint.
 * Audio is never stored permanently and is never sent to Groq.
 *
 * @param {import('../api/client').ApiClient} client
 * @param {{
 *   blob: Blob,
 *   language?: 'auto' | 'en' | 'hi' | 'mr',
 *   durationSec?: number,
 *   token: string,
 *   signal?: AbortSignal,
 *   fetchImpl?: typeof fetch,
 * }} args
 * @returns {Promise<{ transcript: string, language: 'en' | 'hi' | 'mr' | null, language_code: string | null, language_probability: number | null, model: string }>}
 */
export async function transcribeVoice(
  client,
  { blob, language = 'auto', durationSec, token, signal, fetchImpl },
) {
  if (!token) {
    throw new ApiError('http', 'Sign in to use voice input.', { status: 401 });
  }
  if (!(blob instanceof Blob) || blob.size === 0) {
    throw new ApiError('parse', 'The audio recording was empty.');
  }
  if (blob.size > MAX_VOICE_AUDIO_BYTES) {
    throw new ApiError('http', 'Audio recording is too large (max 1.5 MB).', { status: 413 });
  }
  const url = buildUrl(client.baseUrl, '/api/v1/copilot/voice/stt');
  const baseMime = (blob.type.split(';')[0] ?? '').trim().toLowerCase() || 'audio/webm';
  const ext = MIME_TO_EXT[baseMime] ?? 'webm';
  const form = new FormData();
  form.append('file', blob, `voice-note.${ext}`);
  form.append('language', language);
  if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
    form.append('duration_sec', String(Number(durationSec.toFixed(2))));
  }

  const doFetch = fetchImpl ?? globalThis.fetch.bind(globalThis);
  const timed = makeTimedController(url, signal, VOICE_TIMEOUT_MS);
  try {
    let response;
    try {
      response = await doFetch(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: form,
        signal: timed.controller.signal,
      });
    } catch (cause) {
      if (timed.didTimeout()) {
        throw new ApiError('timeout', 'Voice transcription timed out. Please try again.', {
          url,
          cause,
        });
      }
      if (timed.controller.signal.aborted) {
        throw new ApiError('aborted', 'Voice transcription was cancelled.', { url, cause });
      }
      throw new ApiError('network', 'Could not reach the voice service.', { url, cause });
    }
    if (!response.ok) {
      throw new ApiError('http', `Voice transcription failed (HTTP ${response.status}).`, {
        status: response.status,
        url,
      });
    }
    let body;
    try {
      body = await response.json();
    } catch (cause) {
      throw new ApiError('parse', 'Voice response was not valid JSON.', {
        status: response.status,
        url,
        cause,
      });
    }
    const d = body?.data;
    if (typeof d !== 'object' || d === null || typeof d.transcript !== 'string') {
      throw new ApiError('parse', 'Voice response was missing transcript data.', {
        status: response.status,
        url,
      });
    }
    return {
      transcript: d.transcript,
      language:
        d.language === 'en' || d.language === 'hi' || d.language === 'mr' ? d.language : null,
      language_code: typeof d.language_code === 'string' ? d.language_code : null,
      language_probability:
        typeof d.language_probability === 'number' ? d.language_probability : null,
      model: typeof d.model === 'string' ? d.model : 'saaras:v4',
    };
  } finally {
    timed.cleanup();
  }
}

/**
 * Requests spoken WAV audio from the authenticated `POST /api/v1/copilot/voice/tts` endpoint.
 *
 * @param {import('../api/client').ApiClient} client
 * @param {{
 *   text: string,
 *   language?: 'auto' | 'en' | 'hi' | 'mr',
 *   token: string,
 *   signal?: AbortSignal,
 *   fetchImpl?: typeof fetch,
 * }} args
 * @returns {Promise<{ blob: Blob, languageCode: string | null, model: string | null }>}
 */
export async function synthesizeVoice(
  client,
  { text, language = 'auto', token, signal, fetchImpl },
) {
  if (!token) {
    throw new ApiError('http', 'Sign in to listen to answers.', { status: 401 });
  }
  const speechText = prepareSpeechText(text);
  if (!speechText) {
    throw new ApiError('parse', 'There is no readable text for this answer.');
  }
  const url = buildUrl(client.baseUrl, '/api/v1/copilot/voice/tts');
  const resolvedLang = detectSpeechLanguage(speechText, language);

  const doFetch = fetchImpl ?? globalThis.fetch.bind(globalThis);
  const timed = makeTimedController(url, signal, VOICE_TIMEOUT_MS);
  try {
    let response;
    try {
      response = await doFetch(url, {
        method: 'POST',
        headers: {
          Accept: 'audio/wav, application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          text: speechText,
          language: resolvedLang,
        }),
        signal: timed.controller.signal,
      });
    } catch (cause) {
      if (timed.didTimeout()) {
        throw new ApiError('timeout', 'Audio generation timed out. Please try again.', {
          url,
          cause,
        });
      }
      if (timed.controller.signal.aborted) {
        throw new ApiError('aborted', 'Audio generation was cancelled.', { url, cause });
      }
      throw new ApiError('network', 'Could not reach the voice service.', { url, cause });
    }
    if (!response.ok) {
      throw new ApiError('http', `Speech synthesis failed (HTTP ${response.status}).`, {
        status: response.status,
        url,
      });
    }
    const blob = await response.blob();
    if (blob.size === 0) {
      throw new ApiError('parse', 'Voice service returned empty audio.', {
        status: response.status,
        url,
      });
    }
    return {
      blob,
      languageCode: response.headers.get('X-Voice-Language'),
      model: response.headers.get('X-Voice-Model'),
    };
  } finally {
    timed.cleanup();
  }
}
