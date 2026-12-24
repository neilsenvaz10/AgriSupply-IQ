/**
 * Client for Stage 1 deterministic, data-grounded AI Copilot (`POST /api/v1/copilot/ask`).
 * Never attaches Authorization tokens, Firebase UIDs, or phone numbers.
 */

export const MAX_COPILOT_QUESTION_LENGTH = 300;
export const MAX_COPILOT_MARKETS = 5;

/**
 * Validates the grounded copilot response envelope strictly so malformed or deceptive payloads
 * are rejected rather than displayed to farmers.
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
  if (d['external_llm_used'] !== false) {
    throw new Error('Unexpected external LLM flag in Stage 1 copilot response.');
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
  return {
    mode: String(d['mode'] ?? 'deterministic_grounded'),
    intent: String(d['intent'] ?? 'unsupported'),
    answer: d['answer'],
    bullets: Array.isArray(d['bullets']) ? d['bullets'].map(String) : [],
    facts: Array.isArray(d['facts']) ? d['facts'] : [],
    data_sources: Array.isArray(d['data_sources']) ? d['data_sources'] : [],
    disclosures: Array.isArray(d['disclosures']) ? d['disclosures'].map(String) : [],
    suggested_links: Array.isArray(d['suggested_links']) ? d['suggested_links'] : [],
    external_llm_used: false,
    is_live: false,
    not_guaranteed: true,
  };
}

/**
 * Sends a plain-text question (plus optional public UUID context) with zero credentials.
 *
 * @param {import('../api/client').ApiClient} client
 * @param {{
 *   question: string,
 *   commodity_id?: string | null,
 *   state_id?: string | null,
 *   market_ids?: string[],
 * }} payload
 * @param {AbortSignal} [signal]
 */
export function askCopilot(client, payload, signal) {
  return client.post('/api/v1/copilot/ask', {
    body: {
      question: payload.question.trim(),
      ...(payload.commodity_id ? { commodity_id: payload.commodity_id } : {}),
      ...(payload.state_id ? { state_id: payload.state_id } : {}),
      ...(payload.market_ids && payload.market_ids.length > 0
        ? { market_ids: payload.market_ids.slice(0, MAX_COPILOT_MARKETS) }
        : {}),
    },
    parse: parseCopilotResponse,
    ...(signal ? { signal } : {}),
  });
}
