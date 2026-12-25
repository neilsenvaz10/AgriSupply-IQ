import { Router } from 'express';
import { invalid } from '../market/params.js';
import { methodNotAllowed } from '../middleware/methodNotAllowed.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { HttpError } from '../utils/httpError.js';
import {
  ALLOWED_AUDIO_MIME_TYPES,
  MAX_TTS_TEXT_LENGTH,
  MAX_VOICE_AUDIO_BYTES,
  MAX_VOICE_DURATION_SEC,
  hasValidAudioSignature,
  normalizeAudioMimeType,
  synthesizeSpeech,
  transcribeAudio,
} from '../voice/sarvamClient.js';

const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const MAX_MULTIPART_BYTES = MAX_VOICE_AUDIO_BYTES + MULTIPART_OVERHEAD_BYTES;
const ALLOWED_LANGUAGES = new Set(['auto', 'en', 'hi', 'mr']);
const TTS_FIELDS = new Set(['text', 'language']);

/**
 * Reads an incoming request body into a Buffer, aborting early once `maxBytes` is exceeded so
 * oversized uploads are never buffered in full.
 *
 * @param {import('express').Request} req
 * @param {number} maxBytes
 * @returns {Promise<Buffer>}
 */
function readBoundedBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.header('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      reject(
        new HttpError(
          413,
          'PAYLOAD_TOO_LARGE',
          `Audio recording exceeds the ${Math.round(MAX_VOICE_AUDIO_BYTES / 1000)} KB limit.`,
        ),
      );
      return;
    }
    /** @type {Buffer[]} */
    const chunks = [];
    let total = 0;
    let done = false;
    req.on('data', (/** @type {Buffer} */ chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        chunks.length = 0;
        req.destroy();
        reject(
          new HttpError(
            413,
            'PAYLOAD_TOO_LARGE',
            `Audio recording exceeds the ${Math.round(MAX_VOICE_AUDIO_BYTES / 1000)} KB limit.`,
          ),
        );
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(
        err instanceof HttpError
          ? err
          : new HttpError(400, 'INVALID_AUDIO', 'Could not read the uploaded audio.'),
      );
    });
  });
}

/**
 * @param {unknown} raw
 * @returns {'auto' | 'en' | 'hi' | 'mr'}
 */
function parseLanguage(raw) {
  if (raw === undefined || raw === null || raw === '') return 'auto';
  if (typeof raw !== 'string') throw invalid('"language" must be one of: auto, en, hi, mr.');
  const value = raw.trim().toLowerCase();
  if (!ALLOWED_LANGUAGES.has(value)) {
    throw invalid('"language" must be one of: auto, en, hi, mr.');
  }
  return /** @type {'auto' | 'en' | 'hi' | 'mr'} */ (value);
}

/**
 * @param {unknown} body
 * @returns {{ text: string, language: 'auto' | 'en' | 'hi' | 'mr' }}
 */
export function parseTtsBody(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('The body must be a JSON object.');
  }
  const record = /** @type {Record<string, unknown>} */ (body);
  for (const key of Object.keys(record)) {
    if (!TTS_FIELDS.has(key)) throw invalid(`Unknown field "${key.slice(0, 40)}".`);
  }
  const text = record['text'];
  if (typeof text !== 'string' || !text.trim()) {
    throw invalid('"text" must be a non-empty string.');
  }
  if (text.length > MAX_TTS_TEXT_LENGTH * 2) {
    // Allow slightly larger raw Markdown before stripping code blocks; cleaned length is capped strictly.
    throw invalid(`"text" is too long for speech synthesis.`);
  }
  return {
    text,
    language: parseLanguage(record['language']),
  };
}

/**
 * Authenticated Sarvam AI voice endpoints, mounted at `/api/v1/copilot/voice/*`:
 *   - `POST /copilot/voice/stt`  multipart/form-data audio -> Saaras v4 transcript + detected language
 *   - `POST /copilot/voice/tts`  JSON { text, language } -> Bulbul v4 Flash audio/wav
 *
 * Protected by Firebase ID token auth (`requireAuth`), per-address auth-failure limits, and a
 * per-farmer rate limiter keyed by verified `uid`. Never stores audio, never sends audio or PII to
 * Groq, and never logs API keys, audio bytes, transcripts, UIDs, or tokens.
 *
 * @param {{
 *   config?: Partial<Pick<import('../config/env.js').AppConfig, 'sarvamApiKey'>>,
 *   verifyToken?: import('../auth/firebaseVerifier.js').TokenVerifier,
 *   sarvamFetchImpl?: typeof fetch,
 *   limiters?: Partial<Pick<ReturnType<typeof import('../middleware/rateLimit.js').createRateLimiters>, 'profileIp' | 'authFailures' | 'voice'>>,
 *   logger?: import('../utils/logger.js').Logger,
 * }} [options]
 */
export function createVoiceRouter(options = {}) {
  const router = Router();
  const auth = requireAuth(options.verifyToken, options.logger);
  const pass = /** @type {import('express').RequestHandler} */ ((_req, _res, next) => next());
  const { profileIp = pass, authFailures = pass, voice = pass } = options.limiters ?? {};
  const sarvamApiKey = options.config?.sarvamApiKey ?? null;
  const fetchImpl = options.sarvamFetchImpl;

  router.use('/copilot/voice', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const requireSarvamKey = /** @type {import('express').RequestHandler} */ (
    (_req, _res, next) => {
      if (!sarvamApiKey) {
        next(
          new HttpError(
            503,
            'VOICE_UNAVAILABLE',
            'Voice service is not configured on this server.',
          ),
        );
        return;
      }
      next();
    }
  );

  router
    .route('/copilot/voice/stt')
    .all(profileIp, authFailures, auth, voice)
    .post(requireSarvamKey, async (req, res) => {
      const contentType = req.header('content-type') ?? '';
      if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
        throw new HttpError(
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          'Send the audio recording as multipart/form-data.',
        );
      }

      const raw = await readBoundedBody(req, MAX_MULTIPART_BYTES);
      if (raw.length === 0) {
        throw new HttpError(400, 'INVALID_AUDIO', 'The uploaded audio request was empty.');
      }

      let form;
      try {
        form = await new Response(new Uint8Array(raw), {
          headers: { 'content-type': contentType },
        }).formData();
      } catch {
        throw new HttpError(400, 'INVALID_AUDIO', 'Malformed multipart audio upload.');
      }

      const file = form.get('file');
      if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
        throw new HttpError(400, 'INVALID_AUDIO', 'Include an audio file in the "file" field.');
      }

      const mimeType = normalizeAudioMimeType(file.type);
      if (!ALLOWED_AUDIO_MIME_TYPES.has(mimeType)) {
        throw new HttpError(
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          'Unsupported audio format. Use WebM, OGG, WAV, MP3, M4A, FLAC, or AAC.',
        );
      }

      const durationRaw = form.get('duration_sec');
      if (typeof durationRaw === 'string' && durationRaw.trim() !== '') {
        const durationSec = Number(durationRaw);
        if (!Number.isFinite(durationSec) || durationSec <= 0) {
          throw invalid('"duration_sec" must be a positive number.');
        }
        if (durationSec > MAX_VOICE_DURATION_SEC + 1) {
          throw new HttpError(
            400,
            'INVALID_AUDIO',
            `Recordings must be ${MAX_VOICE_DURATION_SEC} seconds or shorter.`,
          );
        }
      }

      const language = parseLanguage(form.get('language'));
      const audioBuffer = Buffer.from(await file.arrayBuffer());
      if (audioBuffer.length === 0) {
        throw new HttpError(400, 'INVALID_AUDIO', 'The audio recording is empty.');
      }
      if (audioBuffer.length > MAX_VOICE_AUDIO_BYTES) {
        throw new HttpError(
          413,
          'PAYLOAD_TOO_LARGE',
          `Audio recording exceeds the ${Math.round(MAX_VOICE_AUDIO_BYTES / 1000)} KB limit.`,
        );
      }
      if (!hasValidAudioSignature(audioBuffer)) {
        throw new HttpError(
          400,
          'INVALID_AUDIO',
          'The uploaded file does not appear to be valid audio.',
        );
      }

      const result = await transcribeAudio({
        apiKey: /** @type {string} */ (sarvamApiKey),
        audioBuffer,
        mimeType,
        language,
        ...(fetchImpl ? { fetchImpl } : {}),
      });

      res.json({
        data: result,
        meta: {
          notice:
            'Transcribed in memory by Sarvam Saaras v4. Audio is not stored and is never sent to Groq.',
        },
      });
    })
    .all(methodNotAllowed(['POST']));

  router
    .route('/copilot/voice/tts')
    .all(profileIp, authFailures, auth, voice)
    .post(requireSarvamKey, async (req, res) => {
      if (!req.is('application/json')) {
        throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the request as application/json.');
      }
      const { text, language } = parseTtsBody(req.body);
      const result = await synthesizeSpeech({
        apiKey: /** @type {string} */ (sarvamApiKey),
        text,
        language,
        ...(fetchImpl ? { fetchImpl } : {}),
      });
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('X-Voice-Model', result.model);
      res.setHeader('X-Voice-Language', result.language_code);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(result.audioBuffer);
    })
    .all(methodNotAllowed(['POST']));

  return router;
}
