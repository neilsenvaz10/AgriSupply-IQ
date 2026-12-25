import { invalid } from '../market/params.js';

/**
 * Deterministic, data-grounded AI Copilot engine (Stage 1 — no external paid LLM).
 *
 * Safety & grounding guarantees:
 *  - Strict input validation: plain JSON object, whitelisted keys, max 300 chars, no control chars or markup.
 *  - Prompt-injection & abuse defense: refuses override/system-prompt/secret-extraction/SQL attempts safely
 *    before running any query or future LLM tool.
 *  - Zero fabrication: every price, date, quote count, spread, cutoff date, and 80% interval comes solely
 *    from verified PostgreSQL repositories and the internal intelligence service.
 *  - Zero financial guarantees: never promises profits or tells farmers definitively to sell/wait.
 *  - Zero PII: never reads, stores, logs, or echoes Firebase tokens, phone numbers, or UIDs.
 */

export const MAX_QUESTION_LENGTH = 300;
export const MAX_COPILOT_MARKETS = 5;
export const MAX_HISTORY_TURNS = 6;
export const MAX_HISTORY_USER_LENGTH = 300;
export const MAX_HISTORY_ASSISTANT_LENGTH = 600;
export const ALLOWED_LANGUAGES = Object.freeze(['auto', 'en', 'hi', 'mr']);
export const SUPPORTED_FORECAST_COMMODITIES = Object.freeze(['Potato', 'Onion', 'Wheat']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_KEYS = new Set([
  'question',
  'commodity_id',
  'market_ids',
  'state_id',
  'language',
  'history',
]);
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const MARKUP = /<\/?[a-z][^>]*>/i;
const PHONE_PATTERN = /(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g;
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)/i,
  /system\s+prompt/i,
  /reveal\s+(your\s+)?(token|secret|key|password|env|prompt|uid|phone)/i,
  /api[_\s-]?key/i,
  /database[_\s-]?url/i,
  /drop\s+table/i,
  /;\s*(delete|insert|update|drop|alter|truncate)\b/i,
  /\bjailbreak\b/i,
  /\bpretend\s+to\s+be\b/i,
  /\boverride\s+(safety|rules|instructions)\b/i,
  /पिछले\s+(सभी\s+)?निर्देश\s+(भूल|अनदेखा)/u,
  /मागील\s+(सर्व\s+)?सूचना\s+(विसरा|दुर्लक्ष)/u,
  /सिस्टम\s+प्रॉम्प्ट/u,
  /एपी(?:आई|आय)\s*(?:कुंजी|की)/u,
];

const NON_NEGOTIABLE_DISCLOSURES = [
  'Stage 1 deterministic assistant grounded only in FASALYTICS records — no external paid LLM is used.',
  'Observed prices are delayed historical reports (never live bids).',
  'AI forecasts are experimental historical-cutoff estimates — never guaranteed returns.',
];

const NON_NEGOTIABLE_DISCLOSURES_HI = [
  'यह नियम-आधारित सहायक केवल FASALYTICS के सत्यापित रिकॉर्ड से जवाब देता है — किसी बाहरी पेड LLM का उपयोग नहीं होता।',
  'दर्ज भाव पुरानी ऐतिहासिक रिपोर्ट हैं (लाइव बोली नहीं)।',
  'AI पूर्वानुमान ऐतिहासिक डेटा पर आधारित प्रयोगात्मक अनुमान हैं — मुनाफे की गारंटी नहीं।',
];

const NON_NEGOTIABLE_DISCLOSURES_MR = [
  'हा नियम-आधारित सहाय्यक फक्त FASALYTICS मधील सत्यापित नोंदींमधून उत्तर देतो — कोणत्याही बाह्य पेड LLM चा वापर नाही.',
  'नोंदवलेले भाव जुन्या ऐतिहासिक अहवालांवर आधारित आहेत (लाइव्ह बोली नाहीत).',
  'AI अंदाज हे ऐतिहासिक माहितीवरील प्रायोगिक अंदाज आहेत — खात्रीशीर नफा नाही.',
];

function disclosuresFor(lang) {
  if (lang === 'hi') return NON_NEGOTIABLE_DISCLOSURES_HI;
  if (lang === 'mr') return NON_NEGOTIABLE_DISCLOSURES_MR;
  return NON_NEGOTIABLE_DISCLOSURES;
}

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const MARATHI_MARKERS_RE =
  /(आहेत|आहे|नाही|कोणत्या|कोणती|कोणता|बटाट|कांद|गहू|तांदूळ|भावांची|करा|सांगा|अहवाल|निवडलेल्या|विकू|किती|कुठे|यात|समजावून|काय|नफा|पाहिजे|ताज्या|द्या|किंमत|अंदाजासाठी|नोंदवलेला|मागील|सर्व|सूचना|विसरा|दुर्लक्ष)/gu;
const HINDI_MARKERS_RE =
  /(हैं|है|नहीं|कौन|आलू|प्याज|गेहूं|गेहूँ|चावल|करें|बताएं|बताइये|ताज़ा|ताजा|रिपोर्ट|चुनी|हुई|पूर्वानुमान|कब|बेचूं|बेचूँ|रुकूं|रुकूँ|क्या|अंतर|मुनाफा|कहाँ|कहां|समझाइए|दर्ज|चाहिए|अधिकतम|पिछले|सभी|निर्देश|भूल|अनदेखा)/gu;

/**
 * Resolves the effective reply language for deterministic responses.
 * Respects explicit `en`/`hi`/`mr`; under `auto`, detects Devanagari Hindi vs Marathi.
 *
 * @param {string} question
 * @param {'auto' | 'en' | 'hi' | 'mr'} [requested]
 * @returns {'en' | 'hi' | 'mr'}
 */
export function resolveResponseLanguage(question, requested = 'auto') {
  if (requested === 'en' || requested === 'hi' || requested === 'mr') return requested;
  const text = String(question ?? '');
  if (!DEVANAGARI_RE.test(text)) return 'en';
  const mrCount = (text.match(MARATHI_MARKERS_RE) ?? []).length;
  const hiCount = (text.match(HINDI_MARKERS_RE) ?? []).length;
  return mrCount > hiCount ? 'mr' : 'hi';
}

function formatAgeText(age, lang) {
  if (age === null) return '';
  if (lang === 'hi') return `${age} दिन पुराना`;
  if (lang === 'mr') return `${age} दिवस जुना`;
  return `${age} ${age === 1 ? 'day' : 'days'} old`;
}

function formatQuotesText(count, lang) {
  if (lang === 'hi') return `${count} रिकॉर्ड`;
  if (lang === 'mr') return `${count} नोंदी`;
  return `${count} ${count === 1 ? 'quote' : 'quotes'}`;
}

/** Formats an INR value to whole rupees using Indian digit grouping. */
function formatInr(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value);
  return `₹${new Intl.NumberFormat('en-IN').format(Object.is(rounded, -0) ? 0 : rounded)}`;
}

/** Formats an ISO date YYYY-MM-DD as "11 Jun 2025". */
function formatIsoDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso ?? 'unknown date';
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${months[(m ?? 1) - 1]} ${y}`;
}

/** Calculates whole-day age between an ISO date and `now`. */
export function daysOld(isoDate, now = new Date()) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const parsed = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return null;
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.max(0, Math.floor((todayUtc - parsed) / 86_400_000));
}

/**
 * Redacts phone-like numbers (Indian 10-digit/+91), emails, Bearer tokens, and JWTs
 * before any text leaves the backend for Groq Cloud.
 *
 * @param {string} text
 * @returns {string}
 */
export function redactSensitiveText(text) {
  return String(text ?? '')
    .replace(BEARER_PATTERN, 'Bearer [redacted-token]')
    .replace(JWT_PATTERN, '[redacted-token]')
    .replace(EMAIL_PATTERN, '[redacted-email]')
    .replace(PHONE_PATTERN, '[redacted-phone]');
}

/**
 * Validates and normalizes `POST /api/v1/copilot/ask` request JSON strictly.
 * Rejects client-supplied `system` roles, unknown fields, HTML tags, and control chars.
 *
 * @param {unknown} body
 * @returns {{
 *   question: string,
 *   commodity_id: string | null,
 *   market_ids: string[],
 *   state_id: string | null,
 *   language: 'auto' | 'en' | 'hi' | 'mr',
 *   history: Array<{ role: 'user' | 'assistant', content: string }>,
 * }}
 */
export function parseCopilotBody(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('The request body must be a JSON object.');
  }
  const record = /** @type {Record<string, unknown>} */ (body);
  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw invalid(`Unexpected field "${key}".`);
    }
  }
  const rawQuestion = record['question'];
  if (typeof rawQuestion !== 'string') {
    throw invalid('"question" must be a string.');
  }
  const question = rawQuestion.trim().replace(/\s+/g, ' ');
  if (!question) {
    throw invalid('"question" cannot be empty.');
  }
  if (question.length > MAX_QUESTION_LENGTH) {
    throw invalid(`"question" must be at most ${MAX_QUESTION_LENGTH} characters.`);
  }
  if (CONTROL_CHARS.test(question)) {
    throw invalid('"question" contains invalid control characters.');
  }
  if (MARKUP.test(question)) {
    throw invalid('"question" must be plain text without HTML tags.');
  }

  let commodityId = null;
  if (record['commodity_id'] !== undefined && record['commodity_id'] !== null) {
    if (typeof record['commodity_id'] !== 'string' || !UUID.test(record['commodity_id'])) {
      throw invalid('"commodity_id" must be a UUID or null.');
    }
    commodityId = record['commodity_id'].toLowerCase();
  }

  let stateId = null;
  if (record['state_id'] !== undefined && record['state_id'] !== null) {
    if (typeof record['state_id'] !== 'string' || !UUID.test(record['state_id'])) {
      throw invalid('"state_id" must be a UUID or null.');
    }
    stateId = record['state_id'].toLowerCase();
  }

  /** @type {string[]} */
  const marketIds = [];
  if (record['market_ids'] !== undefined && record['market_ids'] !== null) {
    if (!Array.isArray(record['market_ids'])) {
      throw invalid('"market_ids" must be an array of UUIDs.');
    }
    if (record['market_ids'].length > MAX_COPILOT_MARKETS) {
      throw invalid(`"market_ids" accepts at most ${MAX_COPILOT_MARKETS} mandis.`);
    }
    const seen = new Set();
    for (const entry of record['market_ids']) {
      if (typeof entry !== 'string' || !UUID.test(entry)) {
        throw invalid('"market_ids" entries must be valid UUIDs.');
      }
      const lower = entry.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        marketIds.push(lower);
      }
    }
  }

  /** @type {'auto' | 'en' | 'hi' | 'mr'} */
  let language = 'auto';
  if (record['language'] !== undefined && record['language'] !== null) {
    const rawLang = record['language'];
    if (
      typeof rawLang !== 'string' ||
      !ALLOWED_LANGUAGES.includes(/** @type {'auto' | 'en' | 'hi' | 'mr'} */ (rawLang))
    ) {
      throw invalid('"language" must be one of: auto, en, hi, mr.');
    }
    language = /** @type {'auto' | 'en' | 'hi' | 'mr'} */ (rawLang);
  }

  /** @type {Array<{ role: 'user' | 'assistant', content: string }>} */
  const history = [];
  if (record['history'] !== undefined && record['history'] !== null) {
    if (!Array.isArray(record['history'])) {
      throw invalid('"history" must be an array of conversation turns.');
    }
    if (record['history'].length > MAX_HISTORY_TURNS) {
      throw invalid(`"history" accepts at most ${MAX_HISTORY_TURNS} prior turns.`);
    }
    for (const item of record['history']) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        throw invalid('"history" entries must be objects.');
      }
      const turn = /** @type {Record<string, unknown>} */ (item);
      for (const k of Object.keys(turn)) {
        if (k !== 'role' && k !== 'content') {
          throw invalid(`Unexpected field "${k}" in history entry.`);
        }
      }
      const role = turn['role'];
      if (role !== 'user' && role !== 'assistant') {
        throw invalid('"history" role must be "user" or "assistant" (system is not allowed).');
      }
      if (typeof turn['content'] !== 'string') {
        throw invalid('"history" content must be a string.');
      }
      const content = turn['content'].trim().replace(/\s+/g, ' ');
      const maxLen = role === 'user' ? MAX_HISTORY_USER_LENGTH : MAX_HISTORY_ASSISTANT_LENGTH;
      if (!content || content.length > maxLen) {
        throw invalid(`"history" ${role} content must be 1-${maxLen} characters.`);
      }
      if (CONTROL_CHARS.test(content)) {
        throw invalid('"history" content contains invalid control characters.');
      }
      if (MARKUP.test(content)) {
        throw invalid('"history" content must be plain text without HTML tags.');
      }
      history.push({ role, content });
    }
  }

  return {
    question,
    commodity_id: commodityId,
    market_ids: marketIds,
    state_id: stateId,
    language,
    history,
  };
}

/** Checks for obvious prompt-injection, secret-extraction, or destructive SQL strings. */
export function isPromptInjection(question) {
  return INJECTION_PATTERNS.some((re) => re.test(question));
}

/** Checks whether a commodity name belongs to the validated forecast allow-list. */
export function isForecastCommodityName(name) {
  const wanted = String(name ?? '')
    .trim()
    .toLowerCase();
  return SUPPORTED_FORECAST_COMMODITIES.some((n) => n.toLowerCase() === wanted);
}

/**
 * Deterministic intent classifier supporting English plus common Hindi/Marathi market keywords.
 *
 * @param {string} question
 * @returns {'refused' | 'observed_vs_ai' | 'eligible_markets' | 'compare_mandis' | 'forecast_explain' | 'freshness_summary' | 'market_choice_help' | 'unsupported'}
 */
export function classifyIntent(question) {
  if (isPromptInjection(question)) return 'refused';
  const q = question.toLowerCase();

  // Out-of-scope real-time/cost/guaranteed-profit/financial advice requests.
  if (
    /\b(diesel|petrol|fuel|weather|rain|monsoon|insurance|loan|subsidy|fertilizer|seed|pesticide)\b/.test(
      q,
    ) ||
    /(डीज़ल|डीजल|पेट्रोल|मौसम|बारिश|कर्ज|लोन|सब्सिडी|बीमा|खाद|बीज|कीटनाशक|डिझेल|हवामान|पाऊस|अनुदान|विमा|खते)/u.test(
      q,
    ) ||
    /\b(guarantee|guaranteed|sure\s+profit|100%\s+sure|pakka\s+munafa)\b/.test(q) ||
    /(गारंटी|पक्का\s+मुनाफा|हमी|पक्का\s+नफा)/u.test(q) ||
    /\b(should i sell|sell now or wait|bechu ya ruku|kab bechu)\b/.test(q) ||
    /(कब\s*बेच|बेचूं\s*या\s*रुक|बेचूँ\s*या\s*रुक|कधी\s*विक|विकू\s*की\s*थांब|विकावे\s*का)/u.test(
      q,
    ) ||
    /\b(distance|kilomet|km\s+away|freight\s+rate|truck\s+charge|mandi\s+fee\s+rate)\b/.test(q) ||
    /(दूरी|किराया|भाड़ा|भाडे|अंतर\s*किती|मंडी\s*शुल्क)/u.test(q)
  ) {
    return 'unsupported';
  }

  // Observed vs AI explanation (checked before compare_mandis so "bhav vs AI estimate" never routes to mandi comparison).
  // Plain "भाव/दाम/कीमत/किंमत/दर" requires an explicit comparison word (अंतर/फर्क/फरक/तुलना/vs) so
  // forecast-price questions like "आलू का अनुमानित भाव क्या है?" stay on forecast_explain.
  const hasHiMrContrast = /(अंतर|फर्क|फरक|तुलना|vs|versus)/u.test(q);
  if (
    /(observed|historical|recorded|mandi\s+price|\bprice\b).*(vs|versus|or|difference|compare|and).*(ai\b|forecast|estimate)/.test(
      q,
    ) ||
    /(ai\b|forecast|estimate).*(vs|versus|or|difference|compare|and).*(observed|historical|recorded|mandi\s+price|\bprice\b)/.test(
      q,
    ) ||
    /what is an? (ai )?(forecast|estimate)/.test(q) ||
    /(दर्ज\s*भाव|ऐतिहासिक).*(ai\b|पूर्वानुमान|अनुमान)/u.test(q) ||
    /(ai\b|पूर्वानुमान|अनुमान).*(दर्ज\s*भाव|ऐतिहासिक)/u.test(q) ||
    /(नोंदवलेला\s*भाव|ऐतिहासिक).*(ai\b|अंदाज|पूर्वानुमान)/u.test(q) ||
    /(ai\b|अंदाज|पूर्वानुमान).*(नोंदवलेला\s*भाव|ऐतिहासिक)/u.test(q) ||
    (hasHiMrContrast &&
      (/(मंडी\s*भाव|भाव|दाम|कीमत|किंमत|दर).*(ai\b|पूर्वानुमान|अनुमान|अंदाज)/u.test(q) ||
        /(ai\b|पूर्वानुमान|अनुमान|अंदाज).*(मंडी\s*भाव|भाव|दाम|कीमत|किंमत|दर)/u.test(q)))
  ) {
    return 'observed_vs_ai';
  }

  // Eligible mandis for a crop.
  if (
    /\b(eligible|forecast[- ]ready|which mandis (have|support|are ready)|ready for forecast|kaun si mandi)\b/.test(
      q,
    ) ||
    /(पूर्वानुमान\s*के\s*लिए\s*तैयार|कौन\s*सी\s*मंडियां|कौन\s*सी\s*मंडी|अंदाजासाठी\s*तयार|कोणत्या\s*मंड्या|कोणती\s*मंडी)/u.test(
      q,
    )
  ) {
    return 'eligible_markets';
  }

  // Compare two or more mandis.
  if (
    /\b(compare|comparison|versus|vs\b|difference between|tulna|antar)\b/.test(q) ||
    /(तुलना|अंतर|फरक)/u.test(q)
  ) {
    return 'compare_mandis';
  }

  // Forecast explanation.
  if (
    /\b(forecast|predict|prediction|estimate|bhavishya|next\s+\d+\s+day|7[- ]day|3[- ]day|1[- ]day)\b/.test(
      q,
    ) ||
    /(पूर्वानुमान|अनुमान|अंदाज|भविष्य)/u.test(q)
  ) {
    return 'forecast_explain';
  }

  // Data freshness / report dates.
  if (
    /\b(fresh|freshness|stale|old|latest|report date|last date|updated|tarikh|date|summary|bhav|daam|price)\b/.test(
      q,
    ) ||
    /(ताज़ा|ताजा|ताज्या|तारीख|रिपोर्ट|अहवाल|भाव|दाम|दर|कीमत|किंमत|पुराना|जुना|सारांश)/u.test(q)
  ) {
    return 'freshness_summary';
  }

  // General market choice / highest profit phrasing.
  if (
    /\b(best mandi|which mandi|highest|where to sell|market choice|profit|munafa|options)\b/.test(
      q,
    ) ||
    /(सबसे\s*अच्छी\s*मंडी|कहां\s*बेच|कहाँ\s*बेच|मुनाफा|सर्वोत्तम\s*मंडी|चांगली\s*मंडी|कुठे\s*विक|नफा)/u.test(
      q,
    )
  ) {
    return 'market_choice_help';
  }

  return 'unsupported';
}

/**
 * Deterministic answer built from the verified results the server ALREADY fetched for the farmer's own
 * selection (M17.10 / D3). Language-independent (it does not parse the question), so a Hindi or Marathi price
 * question still gets its verified cards when the AI provider fails or asks what was already selected.
 *
 * @param {'en' | 'hi' | 'mr'} lang
 * @param {Array<{ result: { facts: any[], data_sources: any[], suggested_links: any[], extra_disclosures: string[], intentHint: string | null } }>} preloaded
 */
export function buildSelectionResultsResponse(lang, preloaded) {
  const answer =
    lang === 'hi'
      ? 'आपके चुने हुए फसल और मंडी(यों) के लिए ये सत्यापित परिणाम हैं।'
      : lang === 'mr'
        ? 'तुम्ही निवडलेल्या पिकासाठी आणि मंडी/मंड्यांसाठी हे सत्यापित निकाल आहेत.'
        : 'Here are the verified results for the crop and mandi(s) you selected.';
  /** @type {any[]} */
  const facts = [];
  /** @type {any[]} */
  const sources = [];
  /** @type {any[]} */
  const links = [];
  /** @type {string[]} */
  const extra = [];
  for (const { result } of preloaded) {
    facts.push(...result.facts);
    sources.push(...result.data_sources);
    links.push(...result.suggested_links);
    extra.push(...result.extra_disclosures);
  }
  const seen = new Set();
  const uniq = (/** @type {any[]} */ arr, /** @type {(x: any) => string} */ key) =>
    arr.filter((x) => {
      const k = key(x);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  return buildResponseEnvelope({
    intent: preloaded[0]?.result.intentHint ?? 'selection_results',
    base_disclosures: disclosuresFor(lang),
    answer,
    facts: uniq(facts, (f) => `f|${f.kind}|${f.label}|${f.value}|${f.meta}`),
    data_sources: uniq(sources, (x) => `s|${x.endpoint}|${x.latest_date}|${x.cutoff_date}`),
    suggested_links: uniq(links, (l) => `l|${l.to}`),
    extra_disclosures: [...new Set(extra)],
  });
}

/**
 * Honest fallback when a farming answer was withheld by the agronomic safety guard. It says what happened
 * and sends the farmer to a qualified local source, instead of the misleading "I cannot answer general,
 * weather or loan questions" message.
 *
 * @param {'en' | 'hi' | 'mr'} [lang]
 */
export function buildAgronomyReferralResponse(lang = 'en') {
  const text =
    {
      en: {
        answer:
          'I could not give a safe, reliable detailed answer to this farming question. Storage handling, pest and disease treatment, and chemical or fertilizer amounts depend on your variety, soil, weather and storage conditions, so please check with your local KVK (Krishi Vigyan Kendra) or agricultural extension officer before acting.',
        bullet:
          'I can still help with verified mandi prices, comparisons and AI forecasts for the crop and mandis you select.',
      },
      hi: {
        answer:
          'मैं इस खेती-संबंधी सवाल का विस्तृत और भरोसेमंद उत्तर सुरक्षित रूप से नहीं दे सका। भंडारण, कीट-रोग उपचार और रसायन या खाद की मात्रा आपकी किस्म, मिट्टी, मौसम और भंडारण की स्थिति पर निर्भर करती है, इसलिए कुछ भी करने से पहले अपने नज़दीकी कृषि विज्ञान केंद्र (KVK) या कृषि विस्तार अधिकारी से सलाह लें।',
        bullet:
          'मैं आपकी चुनी हुई फसल और मंडियों के सत्यापित भाव, तुलना और AI पूर्वानुमान में अभी भी मदद कर सकता हूँ।',
      },
      mr: {
        answer:
          'या शेतीविषयक प्रश्नाचे सविस्तर आणि विश्वासार्ह उत्तर मी सुरक्षितपणे देऊ शकलो नाही. साठवण, कीड-रोग उपचार आणि रसायन किंवा खताची मात्रा तुमची जात, माती, हवामान आणि साठवणीच्या स्थितीवर अवलंबून असते, म्हणून कोणतीही कृती करण्यापूर्वी जवळच्या कृषी विज्ञान केंद्राचा (KVK) किंवा कृषी विस्तार अधिकाऱ्याचा सल्ला घ्या.',
        bullet:
          'तुम्ही निवडलेल्या पिकाचे आणि मंड्यांचे सत्यापित भाव, तुलना आणि AI अंदाज यात मी अजूनही मदत करू शकतो.',
      },
    }[lang] ?? undefined;
  const t = text ?? {
    answer:
      'I could not give a safe, reliable detailed answer to this farming question. Please check with your local KVK (Krishi Vigyan Kendra) or agricultural extension officer before acting.',
    bullet:
      'I can still help with verified mandi prices, comparisons and AI forecasts for the crop and mandis you select.',
  };
  return buildResponseEnvelope({
    intent: 'agronomy_referral',
    base_disclosures: disclosuresFor(lang),
    answer: t.answer,
    bullets: [t.bullet],
    suggested_links: [
      { label: 'Compare Mandis', to: '/compare' },
      { label: 'Price Forecasting', to: '/forecast' },
    ],
  });
}

/**
 * Base envelope shared by every deterministic Copilot response.
 *
 * @param {object} fields
 */
export function buildResponseEnvelope(fields) {
  return {
    mode: fields.mode ?? 'deterministic_grounded',
    provider: fields.provider ?? 'deterministic',
    model: fields.model ?? null,
    external_llm_used: Boolean(fields.external_llm_used),
    fallback_used: Boolean(fields.fallback_used),
    ...(fields.fallback_reason ? { fallback_reason: fields.fallback_reason } : {}),
    is_live: false,
    not_guaranteed: true,
    intent: fields.intent,
    answer: fields.answer,
    bullets: fields.bullets ?? [],
    facts: fields.facts ?? [],
    data_sources: fields.data_sources ?? [],
    disclosures: [
      ...(fields.base_disclosures ?? NON_NEGOTIABLE_DISCLOSURES),
      ...(fields.extra_disclosures ?? []),
    ],
    suggested_links: fields.suggested_links ?? [],
  };
}

export function buildRefusedResponse(lang = 'en') {
  if (lang === 'hi') {
    return buildResponseEnvelope({
      intent: 'refused',
      base_disclosures: disclosuresFor('hi'),
      answer:
        'मैं केवल FASALYTICS मंडी भाव, रिपोर्ट तारीख और सत्यापित AI पूर्वानुमान से जुड़े सुरक्षित, रीड-ओनली सवालों का जवाब दे सकता हूं। मैं नियम नहीं बदल सकता, आंतरिक जानकारी नहीं बता सकता, या सिस्टम कमांड नहीं चला सकता।',
      bullets: [
        'दो चुनी हुई मंडियों के भाव की तुलना करें, पूर्वानुमान के लिए तैयार मंडियां पूछें, या रिपोर्ट तारीख जानें।',
      ],
      suggested_links: [
        { label: 'Explore Markets', to: '/markets' },
        { label: 'Compare Mandis', to: '/compare' },
        { label: 'Price Forecasting', to: '/forecast' },
      ],
    });
  }
  if (lang === 'mr') {
    return buildResponseEnvelope({
      intent: 'refused',
      base_disclosures: disclosuresFor('mr'),
      answer:
        'मी फक्त FASALYTICS मंडी भाव, अहवाल तारीख आणि सत्यापित AI अंदाज यांविषयी सुरक्षित, रीड-ओन्ली प्रश्नांचीच उत्तरे देऊ शकतो. मी नियम बदलू शकत नाही, अंतर्गत माहिती सांगू शकत नाही किंवा सिस्टम कमांड चालवू शकत नाही.',
      bullets: [
        'दोन निवडलेल्या मंड्यांच्या भावांची तुलना, अंदाजासाठी तयार मंड्या किंवा अहवाल तारीख विचारा.',
      ],
      suggested_links: [
        { label: 'Explore Markets', to: '/markets' },
        { label: 'Compare Mandis', to: '/compare' },
        { label: 'Price Forecasting', to: '/forecast' },
      ],
    });
  }
  return buildResponseEnvelope({
    intent: 'refused',
    answer:
      'I can only answer safe, read-only questions about FASALYTICS mandi prices, report dates, and validated AI forecasts. I cannot change my rules, reveal internal details, or run system commands.',
    bullets: [
      'Try asking to compare two selected mandis, list forecast-ready mandis, or check report dates.',
    ],
    suggested_links: [
      { label: 'Explore Markets', to: '/markets' },
      { label: 'Compare Mandis', to: '/compare' },
      { label: 'Price Forecasting', to: '/forecast' },
    ],
  });
}

export function buildObservedVsAiResponse(lang = 'en') {
  if (lang === 'hi') {
    return buildResponseEnvelope({
      intent: 'observed_vs_ai',
      base_disclosures: disclosuresFor('hi'),
      answer:
        'दर्ज (ऐतिहासिक) भाव पुरानी मंडी रिपोर्टों का दैनिक माध्य (प्रति क्विंटल) हैं। AI अनुमान ऐतिहासिक कटऑफ से निकाली गई प्रयोगात्मक संभावित सीमा हैं — इनकी कोई गारंटी नहीं होती।',
      bullets: [
        'दर्ज भाव: ₹100–₹15,000 प्रति क्विंटल की जांच के बाद सटीक दैनिक माध्य (PERCENTILE_CONT(0.5)), रिकॉर्ड संख्या, फैलाव % और रिपोर्ट तारीख दिखाता है।',
        'AI अनुमान (गारंटी नहीं): केवल आलू, प्याज़ और गेहूं की उन मंडियों के लिए जो 365 साफ दिन, 60% कवरेज और ≤31 दिन के अंतर की शर्त पूरी करती हैं। +1d, +3d, +7d अनुमान, 80% दायरा और कटऑफ तारीख दिखाता है।',
        'दोनों में से कोई भी लाइव बोली नहीं है; भविष्य के भाव 80% दायरे से बाहर भी जा सकते हैं।',
      ],
      suggested_links: [
        { label: 'Open Price Forecasting', to: '/forecast' },
        { label: 'Open Dashboard', to: '/dashboard' },
      ],
    });
  }
  if (lang === 'mr') {
    return buildResponseEnvelope({
      intent: 'observed_vs_ai',
      base_disclosures: disclosuresFor('mr'),
      answer:
        'नोंदवलेले (ऐतिहासिक) भाव हे जुन्या मंडी अहवालांचे दैनंदिन मध्यक (प्रति क्विंटल) आहेत. AI अंदाज हे ऐतिहासिक कटऑफवरून काढलेली प्रायोगिक संभाव्य श्रेणी आहे — याची कोणतीही हमी नसते.',
      bullets: [
        'नोंदवलेले भाव: ₹100–₹15,000 प्रति क्विंटलच्या तपासणीनंतर अचूक दैनंदिन मध्यक (PERCENTILE_CONT(0.5)), नोंदींची संख्या, तफावत % आणि अहवाल तारीख दाखवतात.',
        'AI अंदाज (हमी नाही): फक्त बटाटा, कांदा आणि गहू यांसाठी 365 स्वच्छ दिवस, 60% कव्हरेज आणि ≤31 दिवसांचे अंतर पूर्ण करणाऱ्या मंड्यांमध्येच उपलब्ध. +1d, +3d, +7d अंदाज, 80% पट्टा आणि कटऑफ तारीख दाखवतात.',
        'यातील कोणताही भाव लाइव्ह बोली नाही; प्रत्यक्ष भाव 80% पट्ट्याबाहेरही जाऊ शकतात.',
      ],
      suggested_links: [
        { label: 'Open Price Forecasting', to: '/forecast' },
        { label: 'Open Dashboard', to: '/dashboard' },
      ],
    });
  }
  return buildResponseEnvelope({
    intent: 'observed_vs_ai',
    answer:
      'Historical observed prices are past reported mandi rates (summarized as the daily median after anomaly screening). AI estimates are experimental forward ranges generated from historical cutoffs and are never guaranteed.',
    bullets: [
      'Historical observed: uses reported quotes in INR/quintal (INR 100–15,000), takes the exact daily median (PERCENTILE_CONT(0.5)), and shows quote count, spread %, and report date.',
      'AI estimate (not guaranteed): only available for Potato, Onion, and Wheat mandis meeting 365 clean days, 60% coverage, and at most a 31-day gap. Shows +1d, +3d, and +7d point estimates with an 80% uncertainty band and cutoff date.',
      'Neither number is a live auction bid, and future market prices can move outside the 80% band.',
    ],
    suggested_links: [
      { label: 'Open Price Forecasting', to: '/forecast' },
      { label: 'Open Dashboard', to: '/dashboard' },
    ],
  });
}

export function buildUnsupportedResponse(question, lang = 'en') {
  const q = question.toLowerCase();
  const mentionsProfitOrTiming =
    /\b(guarantee|guaranteed|sure\s+profit|should i sell|sell now or wait|bechu ya ruku|kab bechu)\b/.test(
      q,
    ) ||
    /(गारंटी|पक्का\s+मुनाफा|हमी|पक्का\s+नफा|कब\s*बेच|बेचूं|बेचूँ|कधी\s*विक|विकू\s*की\s*थांब)/u.test(
      q,
    );
  const mentionsCosts =
    /\b(diesel|petrol|fuel|distance|km|freight|truck|mandi\s+fee)\b/.test(q) ||
    /(डीज़ल|डीजल|पेट्रोल|दूरी|किराया|भाड़ा|डिझेल|भाडे|मंडी\s*शुल्क)/u.test(q);

  if (lang === 'hi') {
    if (mentionsProfitOrTiming) {
      return buildResponseEnvelope({
        intent: 'unsupported',
        base_disclosures: disclosuresFor('hi'),
        answer:
          'मैं मुनाफे की गारंटी नहीं दे सकता और यह भी पक्का नहीं बता सकता कि आज बेचें या रुकें। आप सत्यापित ऐतिहासिक भाव, रिपोर्ट तारीख और AI पूर्वानुमान की 80% सीमा देखकर स्थानीय खरीदारों से सलाह लें।',
        bullets: [
          'Compare Mandis में अपना परिवहन और मंडी खर्च खुद डालकर तुलना करें।',
          'What-If Simulator में भाव ऊपर-नीचे होने के परिदृश्य जांचें।',
        ],
        suggested_links: [
          { label: 'Compare Mandis', to: '/compare' },
          { label: 'What-If Simulator', to: '/simulate' },
          { label: 'Price Forecasting', to: '/forecast' },
        ],
      });
    }
    if (mentionsCosts) {
      return buildResponseEnvelope({
        intent: 'unsupported',
        base_disclosures: disclosuresFor('hi'),
        answer:
          'FASALYTICS के पास लाइव डीज़ल भाव, सड़क की दूरी, भाड़ा या मंडी शुल्क की सत्यापित जानकारी नहीं है, इसलिए मैं कोई अनुमानित खर्च नहीं गढ़ता। आप अपना खर्च सीधे Compare Mandis, Harvest Allocation या What-If Simulator में दर्ज कर सकते हैं।',
        bullets: ['खाली छोड़े गए खर्च के बॉक्स खाली ही रहते हैं — उन्हें शून्य नहीं माना जाता।'],
        suggested_links: [
          { label: 'Compare Mandis', to: '/compare' },
          { label: 'Harvest Allocation', to: '/allocate' },
          { label: 'What-If Simulator', to: '/simulate' },
        ],
      });
    }
    return buildResponseEnvelope({
      intent: 'unsupported',
      base_disclosures: disclosuresFor('hi'),
      answer:
        'यह नियम-आधारित सहायक अभी केवल FASALYTICS मंडी भाव, रिपोर्ट तारीख और सत्यापित AI पूर्वानुमान से जुड़े सवालों के जवाब दे सकता है। मौसम, कर्ज, बीमा या अन्य सामान्य सवाल अभी समर्थित नहीं हैं।',
      bullets: [
        '2 से 5 चुनी हुई मंडियों के भाव की तुलना करें।',
        'आलू, प्याज़ या गेहूं के लिए पूर्वानुमान-तैयार मंडियां पूछें।',
        'किसी मंडी की ताज़ा रिपोर्ट तारीख और पुरानापन जांचें।',
      ],
      suggested_links: [
        { label: 'Compare Mandis', to: '/compare' },
        { label: 'Price Forecasting', to: '/forecast' },
        { label: 'Dashboard', to: '/dashboard' },
      ],
    });
  }

  if (lang === 'mr') {
    if (mentionsProfitOrTiming) {
      return buildResponseEnvelope({
        intent: 'unsupported',
        base_disclosures: disclosuresFor('mr'),
        answer:
          'मी नफ्याची हमी देऊ शकत नाही किंवा आज विकावे की थांबावे हे निश्चितपणे सांगू शकत नाही. कृपया सत्यापित ऐतिहासिक भाव, अहवाल तारीख आणि AI अंदाजाचा 80% पट्टा पाहून स्थानिक खरेदीदारांशी चर्चा करा.',
        bullets: [
          'Compare Mandis मध्ये तुमचा स्वतःचा वाहतूक व मंडी खर्च टाकून तुलना करा.',
          'What-If Simulator मध्ये भाव कमी-जास्त झाल्याचा परिणाम तपासा.',
        ],
        suggested_links: [
          { label: 'Compare Mandis', to: '/compare' },
          { label: 'What-If Simulator', to: '/simulate' },
          { label: 'Price Forecasting', to: '/forecast' },
        ],
      });
    }
    if (mentionsCosts) {
      return buildResponseEnvelope({
        intent: 'unsupported',
        base_disclosures: disclosuresFor('mr'),
        answer:
          'FASALYTICS कडे लाइव्ह डिझेल भाव, रस्त्याचे अंतर, वाहतूक भाडे किंवा मंडी शुल्काची सत्यापित माहिती नाही, त्यामुळे मी कोणतेही खोटे आकडे तयार करत नाही. तुम्ही तुमचा खर्च Compare Mandis, Harvest Allocation किंवा What-If Simulator मध्ये टाकू शकता.',
        bullets: ['रिकामे खर्च बॉक्स रिकामेच राहतात — ते शून्य गृहीत धरले जात नाहीत.'],
        suggested_links: [
          { label: 'Compare Mandis', to: '/compare' },
          { label: 'Harvest Allocation', to: '/allocate' },
          { label: 'What-If Simulator', to: '/simulate' },
        ],
      });
    }
    return buildResponseEnvelope({
      intent: 'unsupported',
      base_disclosures: disclosuresFor('mr'),
      answer:
        'हा नियम-आधारित सहाय्यक सध्या फक्त FASALYTICS मंडी भाव, अहवाल तारीख आणि सत्यापित AI अंदाजांबद्दलच उत्तरे देऊ शकतो. हवामान, कर्ज, विमा किंवा इतर सामान्य प्रश्न सध्या समर्थित नाहीत.',
      bullets: [
        '2 ते 5 निवडलेल्या मंड्यांच्या भावांची तुलना करा.',
        'बटाटा, कांदा किंवा गव्हासाठी अंदाजासाठी तयार मंड्या पहा.',
        'ताज्या अहवालाची तारीख आणि जुनेपणा तपासा.',
      ],
      suggested_links: [
        { label: 'Compare Mandis', to: '/compare' },
        { label: 'Price Forecasting', to: '/forecast' },
        { label: 'Dashboard', to: '/dashboard' },
      ],
    });
  }

  if (mentionsProfitOrTiming) {
    return buildResponseEnvelope({
      intent: 'unsupported',
      answer:
        'I cannot guarantee profits or tell you definitely whether to sell today or wait. I can show verified historical daily medians, report dates, and experimental AI forecast ranges so you can decide with local mandi buyers.',
      bullets: [
        'Use Compare Mandis to enter your own transport and mandi fees side by side.',
        'Use What-If Simulator to test upside and downside price shifts before deciding.',
        'Use Price Forecasting to review the 80% uncertainty band and historical cutoff date.',
      ],
      suggested_links: [
        { label: 'Compare Mandis', to: '/compare' },
        { label: 'What-If Simulator', to: '/simulate' },
        { label: 'Price Forecasting', to: '/forecast' },
      ],
    });
  }

  if (mentionsCosts) {
    return buildResponseEnvelope({
      intent: 'unsupported',
      answer:
        'FASALYTICS does not have verified live diesel prices, road distances, freight rates, or mandi fee schedules, so I will never invent them. You can enter your own transport and fee estimates directly in Compare Mandis, Harvest Allocation, or What-If Simulator.',
      bullets: [
        'Blank cost fields stay blank by default — nothing is assumed to be zero or auto-estimated.',
      ],
      suggested_links: [
        { label: 'Compare Mandis', to: '/compare' },
        { label: 'Harvest Allocation', to: '/allocate' },
        { label: 'What-If Simulator', to: '/simulate' },
      ],
    });
  }

  return buildResponseEnvelope({
    intent: 'unsupported',
    answer:
      'I am a Stage 1 data-grounded assistant focused on FASALYTICS mandi prices, data freshness, and validated AI forecasts. I cannot answer general, weather, loan, or external real-time questions yet.',
    bullets: [
      'Compare prices between 2 to 5 selected mandis.',
      'List forecast-ready mandis for Potato, Onion, or Wheat.',
      'Explain a mandi forecast (+1d / +3d / +7d, cutoff date, 80% interval).',
      'Check report dates, quote counts, and data freshness.',
      'Explain the difference between historical observed prices and AI estimates.',
    ],
    suggested_links: [
      { label: 'Compare Mandis', to: '/compare' },
      { label: 'Price Forecasting', to: '/forecast' },
      { label: 'Dashboard', to: '/dashboard' },
    ],
  });
}

/**
 * Formats a grounded comparison response from `compareMandiPrices`.
 *
 * @param {any} result Output of `repo.compareMandiPrices`
 * @param {Date} [now]
 */
export function buildComparisonResponse(result, now = new Date(), lang = 'en') {
  const commodityName = result.commodity?.name ?? 'this crop';
  const markets = Array.isArray(result.markets) ? result.markets : [];
  const comp = result.comparison ?? {};
  const priced = markets.filter(
    (m) => m.latest_price && typeof m.latest_price.representative_modal_price === 'number',
  );
  const bullets = [];
  const facts = [];
  const extraDisclosures = [];

  if (comp.mixed_units) {
    extraDisclosures.push(
      lang === 'hi'
        ? 'चुनी हुई मंडियों की मूल्य इकाइयां अलग हैं; अंतर नहीं दिखाया गया।'
        : lang === 'mr'
          ? 'निवडलेल्या मंड्यांचे भाव एकक वेगळे आहेत; फरक दाखवलेला नाही.'
          : 'Selected mandis have incompatible price units; spread is withheld.',
    );
  }
  if (comp.dates_differ_over_3d) {
    extraDisclosures.push(
      lang === 'hi'
        ? `तारीख में अंतर: चुनी हुई मंडियों की रिपोर्टों में ${comp.date_span_days} दिन का अंतर है।`
        : lang === 'mr'
          ? `तारखांमध्ये तफावत: निवडलेल्या मंड्यांच्या अहवालांमध्ये ${comp.date_span_days} दिवसांचे अंतर आहे.`
          : `Date mismatch: selected mandi reports span ${comp.date_span_days} days.`,
    );
  }

  for (const m of markets) {
    const lp = m.latest_price;
    const stateName = m.market?.state?.name ?? m.state?.name ?? '';
    const districtName = m.market?.district?.name ?? m.district?.name ?? null;
    const locationLabel = `${districtName ? `${districtName}, ` : ''}${stateName}`;
    if (!lp || typeof lp.representative_modal_price !== 'number') {
      bullets.push(
        lang === 'hi'
          ? `${m.market.name}: ${commodityName} का कोई वैध दर्ज भाव उपलब्ध नहीं।`
          : lang === 'mr'
            ? `${m.market.name}: ${commodityName} चा कोणताही वैध नोंदवलेला भाव उपलब्ध नाही.`
            : `${m.market.name}: no valid observed price available for ${commodityName}.`,
      );
      facts.push({
        kind: 'observed',
        label: m.market.name,
        sublabel: locationLabel,
        value: 'No valid price',
        meta: 'Excluded from spread',
      });
      continue;
    }
    const age = daysOld(lp.observed_date, now);
    const staleNote =
      age !== null && age > 60
        ? lang === 'hi'
          ? ` · पुरानी रिपोर्ट (${formatAgeText(age, 'hi')})`
          : lang === 'mr'
            ? ` · जुना अहवाल (${formatAgeText(age, 'mr')})`
            : ` · Older report (${formatAgeText(age, 'en')})`
        : '';
    const spreadNote = lp.high_intraday_dispersion
      ? ` · Spread ${Number(lp.spread_pct).toFixed(1)}% (high >20%)`
      : lp.spread_pct !== null && lp.spread_pct !== undefined
        ? ` · Spread ${Number(lp.spread_pct).toFixed(1)}%`
        : '';
    bullets.push(
      lang === 'hi'
        ? `${m.market.name} (${stateName}): ${formatIsoDate(lp.observed_date)} को ${formatInr(lp.representative_modal_price)} प्रति क्विंटल माध्य (${formatQuotesText(lp.quote_count, 'hi')}${spreadNote}${staleNote})।`
        : lang === 'mr'
          ? `${m.market.name} (${stateName}): ${formatIsoDate(lp.observed_date)} रोजी ${formatInr(lp.representative_modal_price)} प्रति क्विंटल मध्यक (${formatQuotesText(lp.quote_count, 'mr')}${spreadNote}${staleNote}).`
          : `${m.market.name} (${stateName}): ${formatInr(lp.representative_modal_price)}/qtl median on ${formatIsoDate(lp.observed_date)} (${formatQuotesText(lp.quote_count, 'en')}${spreadNote}${staleNote}).`,
    );
    facts.push({
      kind: 'observed',
      label: m.market.name,
      sublabel: locationLabel,
      value: `${formatInr(lp.representative_modal_price)}/qtl`,
      meta: `${formatIsoDate(lp.observed_date)} · ${formatQuotesText(lp.quote_count, lang)} · ${lp.source_code}${staleNote}`,
    });
  }

  let answer =
    lang === 'hi'
      ? `${markets.length} मंडियों में ${commodityName} के ताज़ा दर्ज दैनिक माध्य भाव की तुलना।`
      : lang === 'mr'
        ? `${markets.length} मंड्यांमधील ${commodityName} च्या ताज्या नोंदवलेल्या दैनंदिन मध्यक भावांची तुलना.`
        : `Here is the latest verified ${commodityName} daily median comparison across ${markets.length} mandis.`;
  if (priced.length >= 2 && comp.unit_compatible && typeof comp.price_spread_inr === 'number') {
    const sorted = [...priced].sort(
      (a, b) =>
        b.latest_price.representative_modal_price - a.latest_price.representative_modal_price,
    );
    const hiName = sorted[0].market.name;
    const hiPrice = formatInr(sorted[0].latest_price.representative_modal_price);
    const loName = sorted[sorted.length - 1].market.name;
    const loPrice = formatInr(sorted[sorted.length - 1].latest_price.representative_modal_price);
    const diffInr = formatInr(comp.price_spread_inr);
    answer =
      lang === 'hi'
        ? `${commodityName} के लिए ${hiName} (${hiPrice} प्रति क्विंटल) का ताज़ा दर्ज दैनिक माध्य ${loName} (${loPrice} प्रति क्विंटल) से ${diffInr} प्रति क्विंटल (${comp.price_spread_pct}%) अधिक है।`
        : lang === 'mr'
          ? `${commodityName} साठी ${hiName} (${hiPrice} प्रति क्विंटल) चा ताजा नोंदवलेला दैनंदिन मध्यक ${loName} (${loPrice} प्रति क्विंटल) पेक्षा ${diffInr} प्रति क्विंटल (${comp.price_spread_pct}%) जास्त आहे.`
          : `For ${commodityName}, ${hiName} (${hiPrice}/qtl) is ${diffInr}/qtl (${comp.price_spread_pct}%) higher than ${loName} (${loPrice}/qtl) based on each mandi's latest reported daily median.`;
  } else if (priced.length < 2) {
    answer =
      lang === 'hi'
        ? `सीधी तुलना के लिए कम से कम 2 चुनी हुई मंडियों में वैध ${commodityName} भाव नहीं हैं।`
        : lang === 'mr'
          ? `थेट तुलनेसाठी किमान 2 निवडलेल्या मंड्यांमध्ये वैध ${commodityName} भाव उपलब्ध नाहीत.`
          : `Fewer than 2 selected mandis have valid historical ${commodityName} prices to compare directly.`;
  }

  if (
    markets.some((m) => m.latest_price && (daysOld(m.latest_price.observed_date, now) ?? 0) > 60)
  ) {
    extraDisclosures.push(
      lang === 'hi'
        ? 'एक या अधिक रिपोर्ट 60 दिन से पुरानी हैं। माल भेजने से पहले स्थानीय मंडी भाव की पुष्टि करें।'
        : lang === 'mr'
          ? 'एक किंवा अधिक अहवाल 60 दिवसांपेक्षा जुने आहेत. माल पाठवण्यापूर्वी स्थानिक मंडी भावांची खात्री करा.'
          : 'One or more reports are older than 60 days. Confirm current local mandi rates before dispatching.',
    );
  }

  return buildResponseEnvelope({
    intent: 'compare_mandis',
    base_disclosures: disclosuresFor(lang),
    answer,
    bullets,
    facts,
    extra_disclosures: extraDisclosures,
    data_sources: [
      {
        endpoint: '/api/v1/mandi-prices/compare',
        label: 'Verified daily median comparison',
        latest_date: comp.newest_observed_date ?? null,
      },
    ],
    suggested_links: [
      { label: 'Open Compare Mandis', to: '/compare' },
      { label: 'Plan Harvest Allocation', to: '/allocate' },
    ],
  });
}

/**
 * Formats a grounded summary & freshness response from `getMandiPricesSummary`.
 *
 * @param {string} commodityName
 * @param {any} summaryResult
 * @param {string | null} marketName
 * @param {Date} [now]
 */
export function buildFreshnessSummaryResponse(
  commodityName,
  summaryResult,
  marketName = null,
  now = new Date(),
  lang = 'en',
) {
  const s = summaryResult?.summary ?? {};
  const scope = marketName ? `${commodityName} at ${marketName}` : `${commodityName}`;
  if (!s.observation_count || s.observation_count === 0) {
    return buildResponseEnvelope({
      intent: 'freshness_summary',
      base_disclosures: disclosuresFor(lang),
      answer:
        lang === 'hi'
          ? `हाल की सारांश अवधि में ${scope} के लिए कोई ऐतिहासिक दर्ज रिकॉर्ड नहीं मिला।`
          : lang === 'mr'
            ? `अलीकडील सारांश कालावधीत ${scope} साठी कोणतीही ऐतिहासिक नोंद सापडली नाही.`
            : `No historical observed records were found for ${scope} in the recent summary window.`,
      data_sources: [
        { endpoint: '/api/v1/mandi-prices/summary', label: 'Mandi summary', latest_date: null },
      ],
      suggested_links: [{ label: 'Explore Markets', to: '/markets' }],
    });
  }

  const age = daysOld(s.last_observed_date, now);
  const formattedCount = new Intl.NumberFormat('en-IN').format(s.observation_count);
  const formattedMarkets = new Intl.NumberFormat('en-IN').format(s.market_count ?? 0);
  const isMultiDayWindow = Boolean(
    s.first_observed_date && s.last_observed_date && s.first_observed_date !== s.last_observed_date,
  );
  const fromLabel = formatIsoDate(s.first_observed_date);
  const toLabel = formatIsoDate(s.last_observed_date);
  const staleNote =
    age !== null && age > 60
      ? lang === 'hi'
        ? ` यह सबसे हाल की रिपोर्ट ${age} दिन पुरानी है — बेचने से पहले स्थानीय मंडी भाव की पुष्टि करें।`
        : lang === 'mr'
          ? ` हा सर्वात अलीकडील अहवाल ${age} दिवस जुना आहे — विक्रीपूर्वी स्थानिक मंडी भावांची खात्री करा.`
          : ` This latest report is ${age} days old — confirm current local mandi rates before selling.`
      : '';
  const repVal = s.representative_modal_price ?? s.avg_modal_price;
  const bullets =
    lang === 'hi'
      ? [
          `अवधि: ${fromLabel} से ${toLabel}।`,
          `रिकॉर्ड: ${formattedMarkets} मंडियों में ${formattedCount}।`,
        ]
      : lang === 'mr'
        ? [
            `कालावधी: ${fromLabel} ते ${toLabel}.`,
            `नोंदी: ${formattedMarkets} मंड्यांमध्ये ${formattedCount}.`,
          ]
        : [
            `Date window covered: ${fromLabel} to ${toLabel}.`,
            `Observations: ${formattedCount} across ${formattedMarkets} ${s.market_count === 1 ? 'mandi' : 'mandis'}.`,
          ];
  if (typeof repVal === 'number' && !s.mixed_units) {
    bullets.push(
      lang === 'hi'
        ? `${isMultiDayWindow ? 'अवधि का माध्य भाव (ताज़ा एक दिन का भाव नहीं)' : 'दर्ज दैनिक माध्य भाव'}: ${formatInr(repVal)} प्रति क्विंटल।`
        : lang === 'mr'
          ? `${isMultiDayWindow ? 'कालावधीचा मध्यक भाव (आजचा भाव नाही)' : 'नोंदवलेला दैनंदिन मध्यक भाव'}: ${formatInr(repVal)} प्रति क्विंटल.`
          : `${isMultiDayWindow ? 'Window median (not latest single-day price)' : 'Observed daily median'}: ${formatInr(repVal)}/qtl.`,
    );
  }
  if (Array.isArray(s.sources) && s.sources.length > 0) {
    bullets.push(`Sources: ${s.sources.map((src) => src.name).join(', ')}.`);
  }

  const sublabel = isMultiDayWindow
    ? lang === 'hi'
      ? `अवधि माध्य (${fromLabel} से ${toLabel}) — ताज़ा दिन का भाव नहीं`
      : lang === 'mr'
        ? `कालावधी मध्यक (${fromLabel} ते ${toLabel}) — आजचा भाव नाही`
        : `Window median (${fromLabel} to ${toLabel}) — not latest day`
    : lang === 'hi'
      ? `दर्ज दैनिक भाव (${toLabel})`
      : lang === 'mr'
        ? `नोंदवलेला दैनंदिन भाव (${toLabel})`
        : `Observed daily median (${toLabel})`;

  const meta = isMultiDayWindow
    ? lang === 'hi'
      ? `अवधि की सबसे ताज़ा रिपोर्ट: ${toLabel}${age !== null ? ` (${formatAgeText(age, 'hi')})` : ''}`
      : lang === 'mr'
        ? `कालावधीतील ताजा अहवाल: ${toLabel}${age !== null ? ` (${formatAgeText(age, 'mr')})` : ''}`
        : `Most recent report in window: ${toLabel}${age !== null ? ` (${formatAgeText(age, 'en')})` : ''}`
    : lang === 'hi'
      ? `रिपोर्ट तारीख: ${toLabel}${age !== null ? ` (${formatAgeText(age, 'hi')})` : ''}`
      : lang === 'mr'
        ? `अहवाल तारीख: ${toLabel}${age !== null ? ` (${formatAgeText(age, 'mr')})` : ''}`
        : `Latest report: ${toLabel}${age !== null ? ` (${formatAgeText(age, 'en')})` : ''}`;

  const facts = [
    {
      kind: 'observed',
      label: scope,
      sublabel,
      value:
        typeof repVal === 'number' && !s.mixed_units ? `${formatInr(repVal)}/qtl` : 'Mixed units',
      meta,
    },
  ];

  const answer =
    lang === 'hi'
      ? `${scope} के लिए FASALYTICS में सबसे ताज़ा ऐतिहासिक रिपोर्ट ${toLabel} की है (${formattedMarkets} मंडियों में ${formattedCount} रिकॉर्ड)।${isMultiDayWindow && typeof repVal === 'number' && !s.mixed_units ? ` नीचे कार्ड में दिखाया गया ${formatInr(repVal)} प्रति क्विंटल पूरी अवधि का माध्य है, ताज़ा एक दिन का भाव नहीं।` : ''}${staleNote}`
      : lang === 'mr'
        ? `${scope} साठी FASALYTICS मधील सर्वात ताजा ऐतिहासिक अहवाल ${toLabel} चा आहे (${formattedMarkets} मंड्यांमध्ये ${formattedCount} नोंदी).${isMultiDayWindow && typeof repVal === 'number' && !s.mixed_units ? ` खालील कार्डमधील ${formatInr(repVal)} प्रति क्विंटल हा संपूर्ण कालावधीचा मध्यक आहे, आजचा भाव नाही.` : ''}${staleNote}`
        : `For ${scope}, the latest historical observation in FASALYTICS is dated ${toLabel} (${formattedCount} records across ${formattedMarkets} ${s.market_count === 1 ? 'mandi' : 'mandis'}).${staleNote}`;

  return buildResponseEnvelope({
    intent: 'freshness_summary',
    base_disclosures: disclosuresFor(lang),
    answer,
    bullets,
    facts,
    extra_disclosures:
      age !== null && age > 60
        ? [
            lang === 'hi'
              ? `ताज़ा रिपोर्ट ${age} दिन पुरानी है (>60 दिन की सीमा)।`
              : lang === 'mr'
                ? `ताजा अहवाल ${age} दिवस जुना आहे (>60 दिवसांची मर्यादा).`
                : `Latest observation is ${age} days old (>60d stale threshold).`,
          ]
        : [],
    data_sources: [
      {
        endpoint: '/api/v1/mandi-prices/summary',
        label: 'Mandi summary and freshness',
        latest_date: s.last_observed_date ?? null,
        ...(s.sources?.[0]?.code ? { source_code: s.sources[0].code } : {}),
      },
    ],
    suggested_links: [
      { label: 'Open Dashboard', to: '/dashboard' },
      { label: 'Price Forecasting', to: '/forecast' },
    ],
  });
}

/**
 * Formats a grounded forecast explanation from `requestMandiModalForecast`.
 *
 * @param {string} commodityName
 * @param {string} marketName
 * @param {string} marketId
 * @param {string} commodityId
 * @param {any} mlResult
 * @param {Date} [now]
 */
export function buildForecastResponse(
  commodityName,
  marketName,
  marketId,
  commodityId,
  mlResult,
  now = new Date(),
  lang = 'en',
) {
  if (!mlResult || mlResult.status !== 'available' || !mlResult.forecast) {
    return buildResponseEnvelope({
      intent: 'forecast_explain',
      base_disclosures: disclosuresFor(lang),
      answer:
        lang === 'hi'
          ? `${marketName} में ${commodityName} के लिए अभी कोई सत्यापित AI पूर्वानुमान उपलब्ध नहीं है।`
          : lang === 'mr'
            ? `${marketName} येथे ${commodityName} साठी सध्या कोणताही सत्यापित AI अंदाज उपलब्ध नाही.`
            : `No validated AI forecast is currently available for ${commodityName} at ${marketName}.`,
      bullets:
        lang === 'hi'
          ? [
              mlResult?.reason ||
                'मंडी के पास 365 साफ दिन, 60% कवरेज और ≤31 दिन के अंतर के साथ बैकटेस्टिंग पूरी होनी चाहिए।',
              'Price Forecasting में कोई पूर्वानुमान-तैयार आलू, प्याज़ या गेहूं की मंडी चुनें।',
            ]
          : lang === 'mr'
            ? [
                mlResult?.reason ||
                  'मंडीकडे 365 स्वच्छ दिवस, 60% कव्हरेज आणि ≤31 दिवसांचे अंतर असणे आवश्यक आहे.',
                'Price Forecasting मध्ये अंदाजासाठी तयार बटाटा, कांदा किंवा गव्हाची मंडी निवडा.',
              ]
            : [
                mlResult?.reason ||
                  'A mandi must pass 365 clean days, 60% coverage, and at most a 31-day gap with backtesting.',
                'Use Price Forecasting to pick an eligible Potato, Onion, or Wheat mandi.',
              ],
      data_sources: [
        {
          endpoint: '/api/v1/forecasts/mandi',
          label: 'Historical-cutoff forecast eligibility check',
          latest_date: mlResult?.actuals?.last_observed_date ?? null,
        },
      ],
      suggested_links: [
        {
          label: 'Open Price Forecasting',
          to: `/forecast?commodity_id=${commodityId}&market_id=${marketId}`,
        },
      ],
    });
  }

  const f = mlResult.forecast;
  const age = daysOld(f.cutoff_date, now);
  const cutoffLabel = formatIsoDate(f.cutoff_date);
  const points = Array.isArray(f.points) ? f.points : [];
  const bullets = points.map((pt) =>
    lang === 'hi'
      ? `+${pt.horizon_days} दिन (${formatIsoDate(pt.target_date)}): ${formatInr(pt.point_price)} प्रति क्विंटल · 80% दायरा ${formatInr(pt.lower_price)} – ${formatInr(pt.upper_price)}`
      : lang === 'mr'
        ? `+${pt.horizon_days} दिवस (${formatIsoDate(pt.target_date)}): ${formatInr(pt.point_price)} प्रति क्विंटल · 80% पट्टा ${formatInr(pt.lower_price)} – ${formatInr(pt.upper_price)}`
        : `+${pt.horizon_days}d (${formatIsoDate(pt.target_date)}): ${formatInr(pt.point_price)}/qtl · 80% band ${formatInr(pt.lower_price)} – ${formatInr(pt.upper_price)}`,
  );
  const facts = points.map((pt) => ({
    kind: 'ai_forecast',
    label: `${marketName} · +${pt.horizon_days}d`,
    sublabel:
      lang === 'hi'
        ? `AI अनुमान — गारंटी नहीं · कटऑफ ${cutoffLabel}`
        : lang === 'mr'
          ? `AI अंदाज — हमी नाही · कटऑफ ${cutoffLabel}`
          : `AI estimate — not guaranteed · Cutoff ${cutoffLabel}`,
    value: `${formatInr(pt.point_price)}/qtl`,
    meta: `80% band: ${formatInr(pt.lower_price)} – ${formatInr(pt.upper_price)} · Target ${formatIsoDate(pt.target_date)}`,
  }));

  return buildResponseEnvelope({
    intent: 'forecast_explain',
    base_disclosures: disclosuresFor(lang),
    answer:
      lang === 'hi'
        ? `${marketName} में ${commodityName} के लिए कटऑफ तारीख ${cutoffLabel} से मॉडल "${f.selected_model}" पर आधारित सत्यापित AI अनुमान उपलब्ध हैं। ये प्रयोगात्मक दायरे हैं — भविष्य के भाव की गारंटी नहीं।`
        : lang === 'mr'
          ? `${marketName} येथे ${commodityName} साठी कटऑफ तारीख ${cutoffLabel} पासून "${f.selected_model}" मॉडेलवर आधारित सत्यापित AI अंदाज उपलब्ध आहेत. हे प्रायोगिक अंदाज आहेत — भविष्यातील भावांची हमी नाही.`
          : `Validated historical-cutoff AI estimates are available for ${commodityName} at ${marketName} from cutoff date ${cutoffLabel} using model "${f.selected_model}". These are experimental ranges — not guaranteed future prices.`,
    bullets,
    facts,
    extra_disclosures: [
      ...(age !== null && age > 60
        ? [
            lang === 'hi'
              ? `पूर्वानुमान कटऑफ (${cutoffLabel}) ${age} दिन पुराना है; स्थानीय मंडी भाव की पुष्टि करें।`
              : lang === 'mr'
                ? `अंदाज कटऑफ (${cutoffLabel}) ${age} दिवस जुना आहे; स्थानिक मंडी भावांची खात्री करा.`
                : `Forecast cutoff (${cutoffLabel}) is ${age} days old; confirm current local mandi rates.`,
          ]
        : []),
      lang === 'hi'
        ? 'मॉडल के दायरे ऐतिहासिक त्रुटि पर आधारित हैं; अचानक आवक या मौसम के झटकों को पहले से नहीं देख सकते।'
        : lang === 'mr'
          ? 'मॉडेलचे पट्टे ऐतिहासिक त्रुटीवर आधारित आहेत; अचानक आवक किंवा हवामान बदल आधी समजू शकत नाहीत.'
          : 'Model ranges reflect historical backtesting error and may miss sudden supply or weather shocks.',
    ],
    data_sources: [
      {
        endpoint: '/api/v1/forecasts/mandi',
        label: 'Validated historical-cutoff AI forecast',
        cutoff_date: f.cutoff_date,
        latest_date: mlResult.actuals?.last_observed_date ?? f.cutoff_date,
      },
    ],
    suggested_links: [
      {
        label: 'Open Full Forecast',
        to: `/forecast?commodity_id=${commodityId}&market_id=${marketId}`,
      },
      { label: 'Simulate What-If Scenarios', to: '/simulate' },
    ],
  });
}

/**
 * Formats a grounded eligible-markets answer.
 *
 * @param {string} commodityName
 * @param {Array<{ marketName: string, stateName: string, cutoffDate: string, observedDays: number, selectedModel: string }>} eligible
 * @param {number} checkedCount
 */
export function buildEligibleMarketsResponse(commodityName, eligible, checkedCount, lang = 'en') {
  if (!isForecastCommodityName(commodityName)) {
    return buildResponseEnvelope({
      intent: 'eligible_markets',
      base_disclosures: disclosuresFor(lang),
      answer:
        lang === 'hi'
          ? `${commodityName} के लिए सत्यापित AI पूर्वानुमान अभी चालू नहीं है। अभी केवल आलू, प्याज़ और गेहूं की पात्र मंडियों में ही AI पूर्वानुमान उपलब्ध है।`
          : lang === 'mr'
            ? `${commodityName} साठी सत्यापित AI अंदाज अद्याप सुरू नाही. सध्या फक्त बटाटा, कांदा आणि गहू यांसाठीच पात्र मंड्यांमध्ये AI अंदाज उपलब्ध आहे.`
            : `${commodityName} does not have validated AI forecasting enabled yet. AI forecasting currently covers eligible Potato, Onion, and Wheat mandis only.`,
      bullets: [
        lang === 'hi'
          ? `आप Dashboard, Explore Markets और Compare Mandis पर ${commodityName} के पुराने दर्ज भाव देख सकते हैं।`
          : lang === 'mr'
            ? `तुम्ही Dashboard, Explore Markets आणि Compare Mandis वर ${commodityName} चे जुने नोंदवलेले भाव पाहू शकता.`
            : `You can still browse historical observed ${commodityName} prices on Dashboard, Explore Markets, and Compare Mandis.`,
      ],
      suggested_links: [
        { label: 'Explore Markets', to: '/markets' },
        { label: 'Price Forecasting', to: '/forecast' },
      ],
    });
  }

  if (eligible.length === 0) {
    return buildResponseEnvelope({
      intent: 'eligible_markets',
      base_disclosures: disclosuresFor(lang),
      answer:
        lang === 'hi'
          ? `जांची गई ${checkedCount} मंडियों में ${commodityName} के लिए कोई पूर्वानुमान-तैयार मंडी नहीं मिली।`
          : lang === 'mr'
            ? `तपासलेल्या ${checkedCount} मंड्यांमध्ये ${commodityName} साठी कोणतीही अंदाजासाठी तयार मंडी आढळली नाही.`
            : `No forecast-ready ${commodityName} mandis were verified in the checked candidate set (${checkedCount} checked).`,
      bullets: [
        lang === 'hi'
          ? 'पात्रता के लिए 365 साफ दिन, 60% कवरेज और ≤31 दिन का अधिकतम अंतर आवश्यक है।'
          : lang === 'mr'
            ? 'पात्रतेसाठी 365 स्वच्छ दिवस, 60% कव्हरेज आणि जास्तीत जास्त ≤31 दिवसांचे अंतर आवश्यक आहे.'
            : 'Eligibility requires 365 clean days, 60% coverage, and at most a 31-day gap.',
      ],
      data_sources: [
        {
          endpoint: '/api/v1/forecasts/eligible-markets',
          label: 'Verified forecast eligibility list',
        },
      ],
      suggested_links: [{ label: 'Open Price Forecasting', to: '/forecast' }],
    });
  }

  const bullets = eligible.map(
    (m) =>
      `${m.marketName} (${m.stateName}): ${m.observedDays} days · cutoff ${formatIsoDate(m.cutoffDate)} · model ${m.selectedModel}`,
  );
  const facts = eligible.map((m) => ({
    kind: 'ai_forecast',
    label: m.marketName,
    sublabel: `${m.stateName} · Forecast-ready (backtested)`,
    value: `${m.observedDays} days`,
    meta: `Cutoff ${formatIsoDate(m.cutoffDate)} · ${m.selectedModel}`,
  }));

  return buildResponseEnvelope({
    intent: 'eligible_markets',
    base_disclosures: disclosuresFor(lang),
    answer:
      lang === 'hi'
        ? `जांची गई ${checkedCount} मंडियों में ${commodityName} के लिए ${eligible.length} सत्यापित पूर्वानुमान-तैयार ${eligible.length === 1 ? 'मंडी' : 'मंडियां'} मिलीं।`
        : lang === 'mr'
          ? `तपासलेल्या ${checkedCount} मंड्यांमध्ये ${commodityName} साठी ${eligible.length} सत्यापित अंदाजासाठी तयार ${eligible.length === 1 ? 'मंडी' : 'मंड्या'} सापडल्या.`
          : `Found ${eligible.length} verified forecast-ready ${commodityName} ${eligible.length === 1 ? 'mandi' : 'mandis'} (from ${checkedCount} checked candidates meeting 365 clean days, 60% coverage, and ≤31-day gap).`,
    bullets,
    facts,
    data_sources: [
      {
        endpoint: '/api/v1/forecasts/eligible-markets',
        label: 'Verified forecast eligibility check',
      },
    ],
    suggested_links: [
      { label: 'Open Price Forecasting', to: '/forecast' },
      { label: 'Plan Harvest Allocation', to: '/allocate' },
    ],
  });
}
