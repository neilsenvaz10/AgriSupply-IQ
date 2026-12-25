/**
 * Client for the grounded AI Copilot (`POST /api/v1/copilot/ask`).
 *
 * The server answers in one of three honest ways, and this module validates which one so the UI
 * never mislabels a response:
 *  - `groq`          — Groq Cloud wrote the text; every number card was built by the server.
 *  - `deterministic` — the rule-based engine answered (default server mode).
 *  - `fallback`      — Groq was requested but failed, so the deterministic engine answered.
 *
 * Never attaches Authorization tokens, Firebase UIDs, or phone numbers.
 */

export const MAX_COPILOT_QUESTION_LENGTH = 300;
export const MAX_COPILOT_MARKETS = 5;
/**
 * Copilot requests can run a 365-day all-India summary scan (~3.5 s warm, >5 s cold) or a bounded
 * Groq tool turn (<=12 s) plus deterministic fallback. Keep this above the API's 15 s cap.
 */
export const COPILOT_TIMEOUT_MS = 20_000;
/** Prior messages (not exchanges) sent for follow-ups; the server enforces the same limits. */
export const MAX_COPILOT_HISTORY_TURNS = 6;
export const MAX_HISTORY_USER_LENGTH = 300;
export const MAX_HISTORY_ASSISTANT_LENGTH = 600;

/** Reply language options (value is what the server accepts). */
export const COPILOT_LANGUAGES = Object.freeze([
  { value: 'auto', label: 'Auto' },
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'हिंदी' },
  { value: 'mr', label: 'मराठी' },
]);
const LANGUAGE_VALUES = new Set(COPILOT_LANGUAGES.map((l) => l.value));

const MARKUP = /<\/?[a-z][^>]*>/gi;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** @param {unknown} value */
function asText(value) {
  return typeof value === 'string'
    ? value
    : value === null || value === undefined
      ? ''
      : String(value);
}

/** Internal links only: a response can never send the farmer to an outside site. */
function isInternalPath(to) {
  return typeof to === 'string' && to.startsWith('/') && !to.startsWith('//');
}

/**
 * Validates the grounded copilot response envelope strictly so malformed, inconsistent or
 * deceptive payloads are rejected rather than displayed to farmers.
 *
 * @param {unknown} body
 */
export function parseCopilotResponse(body) {
  if (typeof body !== 'object' || body === null) {
    throw new Error('Copilot response must be an object.');
  }
  const d = /** @type {Record<string, any>} */ (body)['data'];
  if (typeof d !== 'object' || d === null) {
    throw new Error('Copilot response is missing data.');
  }

  // Older servers omit provider metadata; that means the deterministic engine.
  const provider = d['provider'] === undefined ? 'deterministic' : d['provider'];
  if (provider !== 'groq' && provider !== 'deterministic') {
    throw new Error('Unknown copilot provider.');
  }
  const externalLlmUsed = d['external_llm_used'];
  if (typeof externalLlmUsed !== 'boolean') {
    throw new Error('Copilot response must state whether an external LLM was used.');
  }
  const fallbackUsed = d['fallback_used'] === undefined ? false : d['fallback_used'];
  if (typeof fallbackUsed !== 'boolean') {
    throw new Error('Copilot fallback flag must be a boolean.');
  }
  // The three flags must agree; a mismatch would mislabel what produced the answer.
  if (provider === 'groq' && (externalLlmUsed !== true || fallbackUsed !== false)) {
    throw new Error('Inconsistent Groq response flags.');
  }
  if (provider === 'deterministic' && externalLlmUsed !== false) {
    throw new Error('Deterministic responses must not claim an external LLM.');
  }
  if (d['is_live'] !== false) {
    throw new Error('Copilot response must not claim live prices.');
  }
  if (d['not_guaranteed'] !== true) {
    throw new Error('Copilot response must disclose estimates are not guaranteed.');
  }
  if (typeof d['answer'] !== 'string' || !d['answer'].trim()) {
    throw new Error('Copilot response is missing answer text.');
  }

  /** @type {'groq' | 'fallback' | 'deterministic'} */
  const providerKind = provider === 'groq' ? 'groq' : fallbackUsed ? 'fallback' : 'deterministic';

  const facts = (Array.isArray(d['facts']) ? d['facts'] : [])
    .filter((f) => typeof f === 'object' && f !== null)
    .map((f) => ({
      kind: asText(f.kind),
      label: asText(f.label),
      sublabel: asText(f.sublabel),
      value: asText(f.value),
      meta: asText(f.meta),
    }));

  const suggestedLinks = (Array.isArray(d['suggested_links']) ? d['suggested_links'] : [])
    .filter((l) => typeof l === 'object' && l !== null && isInternalPath(l.to))
    .map((l) => ({ label: asText(l.label), to: l.to }));

  return {
    mode: String(d['mode'] ?? 'deterministic_grounded'),
    provider,
    provider_kind: providerKind,
    model: typeof d['model'] === 'string' ? d['model'] : null,
    fallback_reason: typeof d['fallback_reason'] === 'string' ? d['fallback_reason'] : null,
    intent: String(d['intent'] ?? 'unsupported'),
    answer: d['answer'],
    bullets: Array.isArray(d['bullets']) ? d['bullets'].map(String) : [],
    facts,
    data_sources: Array.isArray(d['data_sources']) ? d['data_sources'] : [],
    disclosures: Array.isArray(d['disclosures']) ? d['disclosures'].map(String) : [],
    suggested_links: suggestedLinks,
    external_llm_used: externalLlmUsed,
    fallback_used: fallbackUsed,
    is_live: false,
    not_guaranteed: true,
  };
}

/** @param {string} text @param {number} max */
function cleanTurnText(text, max) {
  const cleaned = String(text ?? '')
    .replace(MARKUP, ' ')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Builds the bounded conversation history sent with a follow-up question, from in-memory chat
 * messages only. Rules (mirrored and enforced again by the server):
 *  - only `user` and `assistant` roles, never `system`;
 *  - only COMPLETED exchanges (a question that failed has no answer and is skipped);
 *  - refused exchanges are skipped, so one blocked message never poisons later turns;
 *  - at most {@link MAX_COPILOT_HISTORY_TURNS} messages (the newest three exchanges),
 *    user text <= 300 chars, assistant text <= 600 chars, always starting with a user message.
 *
 * @param {Array<{ role: string, text?: string, data?: { answer?: string, intent?: string } }>} messages
 * @returns {Array<{ role: 'user' | 'assistant', content: string }>}
 */
export function buildCopilotHistory(messages) {
  /** @type {Array<{ role: 'user' | 'assistant', content: string }>} */
  const turns = [];
  for (let i = 0; i + 1 < messages.length; i += 1) {
    const q = messages[i];
    const a = messages[i + 1];
    if (!q || !a || q.role !== 'user' || a.role !== 'assistant') continue;
    if (!a.data || a.data.intent === 'refused') continue;
    const user = cleanTurnText(q.text ?? '', MAX_HISTORY_USER_LENGTH);
    const assistant = cleanTurnText(a.data.answer ?? '', MAX_HISTORY_ASSISTANT_LENGTH);
    if (!user || !assistant) continue;
    turns.push({ role: 'user', content: user }, { role: 'assistant', content: assistant });
    i += 1;
  }
  return turns.slice(-MAX_COPILOT_HISTORY_TURNS);
}

/**
 * Sends a plain-text question (plus optional public UUID context and bounded in-memory chat history)
 * with zero credentials.
 *
 * @param {import('../api/client').ApiClient} client
 * @param {{
 *   question: string,
 *   commodity_id?: string | null,
 *   state_id?: string | null,
 *   market_ids?: string[],
 *   language?: string,
 *   history?: Array<{ role: 'user' | 'assistant', content: string }>,
 * }} payload
 * @param {AbortSignal} [signal]
 */
export function askCopilot(client, payload, signal) {
  const language =
    payload.language && LANGUAGE_VALUES.has(payload.language) ? payload.language : 'auto';
  // Re-validate here as defence in depth: no system role, bounded size, plain text.
  const history = (payload.history ?? [])
    .filter((t) => (t.role === 'user' || t.role === 'assistant') && t.content)
    .slice(-MAX_COPILOT_HISTORY_TURNS)
    .map((t) => ({
      role: t.role,
      content: cleanTurnText(
        t.content,
        t.role === 'user' ? MAX_HISTORY_USER_LENGTH : MAX_HISTORY_ASSISTANT_LENGTH,
      ),
    }))
    .filter((t) => t.content);
  return client.post('/api/v1/copilot/ask', {
    body: {
      question: payload.question.trim(),
      ...(payload.commodity_id ? { commodity_id: payload.commodity_id } : {}),
      ...(payload.state_id ? { state_id: payload.state_id } : {}),
      ...(payload.market_ids && payload.market_ids.length > 0
        ? { market_ids: payload.market_ids.slice(0, MAX_COPILOT_MARKETS) }
        : {}),
      ...(language !== 'auto' ? { language } : {}),
      ...(history.length > 0 ? { history } : {}),
    },
    parse: parseCopilotResponse,
    timeoutMs: COPILOT_TIMEOUT_MS,
    ...(signal ? { signal } : {}),
  });
}
