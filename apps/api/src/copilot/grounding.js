/**
 * Numeric grounding guard for model-written Copilot text (Milestone 16 Phase 2A).
 *
 * The Groq model may only restate numbers that exist in verified server data. Every number in the
 * model's answer must appear (after normalisation and rounding) in the corpus built from:
 *   - the JSON payloads returned by read-only tools,
 *   - the server-built fact cards and data-source rows,
 *   - the farmer's own current question and prior USER turns (client-forged ASSISTANT turns are
 *     never trusted as evidence).
 * A number that cannot be traced makes the whole model answer invalid, so the route falls back
 * to the deterministic engine, which only prints verified values.
 */

/** Structural numbers (counts, horizons, published thresholds, 100 kg/quintal) allowed without evidence. */
const ALWAYS_ALLOWED = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 31, 60, 80, 100, 365]);

// Devanagari digits U+0966..U+096F (Hindi / Marathi).
const DEVANAGARI_ZERO = 0x0966;

/** @param {string} text */
function toAsciiDigits(text) {
  return String(text).replace(/[\u0966-\u096F]/g, (ch) =>
    String(ch.charCodeAt(0) - DEVANAGARI_ZERO),
  );
}

/**
 * Western (1,234,567) and Indian (12,34,567) grouping first, then plain numbers.
 * @param {string} text
 * @returns {number[]}
 */
function extractNumbers(text) {
  const out = [];
  const re = /\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
  for (const match of toAsciiDigits(text).matchAll(re)) {
    const n = Number(match[0].replace(/,/g, ''));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

/**
 * Corpus numbers are tokenised twice (grouped and plain digit runs) so "1,275", "1275",
 * and "2026-12-22" (-> 2026, 12, 22) are all recognised.
 * @param {string} text
 * @returns {Set<number>}
 */
function corpusNumbers(text) {
  const set = new Set();
  const ascii = toAsciiDigits(text);
  for (const n of extractNumbers(ascii)) addWithRounding(set, n);
  for (const match of ascii.matchAll(/\d+(?:\.\d+)?/g)) {
    addWithRounding(set, Number(match[0]));
  }
  return set;
}

/**
 * @param {Set<number>} set
 * @param {number} n
 */
function addWithRounding(set, n) {
  if (!Number.isFinite(n)) return;
  set.add(n);
  // Allow ordinary rounding of verified values (1275.5 -> 1276, 254.55 -> 254.6 / 255).
  set.add(Math.round(n));
  set.add(Math.floor(n));
  set.add(Math.ceil(n));
  set.add(Math.round(n * 10) / 10);
}

/**
 * Returns the numbers in `answer` that cannot be traced to verified evidence.
 *
 * @param {string} answer Model-written text.
 * @param {string[]} evidenceTexts Serialised verified data (tool payloads, fact cards, sources, user turns).
 * @returns {number[]} Untraceable numbers (empty means the answer is grounded).
 */
export function findUngroundedNumbers(answer, evidenceTexts) {
  const evidence = new Set();
  for (const text of evidenceTexts) {
    for (const n of corpusNumbers(text)) evidence.add(n);
  }
  const bad = [];
  for (const n of extractNumbers(answer)) {
    if (ALWAYS_ALLOWED.has(n) || evidence.has(n)) continue;
    bad.push(n);
  }
  return [...new Set(bad)];
}

/**
 * Lighter guard used ONLY when no FASALYTICS data tool returned records (general agricultural
 * knowledge such as storage curing, rainfall effects, or MSP vs mandi price concepts).
 * Allows harmless 1–2 digit agronomic figures (e.g., "10–15 days curing", "65–70% humidity",
 * "12–18°C") while still blocking:
 *  - any currency/price figure (₹/Rs/INR/rupees/रुपये/quintal + digits not in evidence),
 *  - any ungrounded ISO date or 3+ digit number (e.g., invented mandi prices or years),
 *  - any forged assistant-turn numbers passed only in chat history.
 *
 * @param {string} answer
 * @param {string[]} evidenceTexts
 * @returns {number[]}
 */
const PRICE_CLAIM_RE =
  /(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*(?:rupees?|rs\.?|inr|रुपये|रुपए|रु\.?|\/\s*qtl|per\s+quintal|प्रति\s*क्विंटल)/giu;
const ISO_DATE_RE = /\b20\d{2}-\d{2}-\d{2}\b/g;

export function findUnsupportedMarketClaims(answer, evidenceTexts) {
  const evidence = new Set();
  for (const text of evidenceTexts) {
    for (const n of corpusNumbers(text)) evidence.add(n);
  }
  const ascii = toAsciiDigits(answer);
  const bad = [];

  for (const match of ascii.matchAll(PRICE_CLAIM_RE)) {
    const raw = (match[1] ?? match[2] ?? '').replace(/,/g, '');
    if (!raw || !/^\d+(?:\.\d+)?$/.test(raw)) continue;
    const n = Number(raw);
    if (Number.isFinite(n) && !evidence.has(n)) bad.push(n);
  }
  for (const match of ascii.matchAll(ISO_DATE_RE)) {
    for (const part of match[0].split('-')) {
      const n = Number(part);
      if (Number.isFinite(n) && !ALWAYS_ALLOWED.has(n) && !evidence.has(n)) bad.push(n);
    }
  }
  for (const n of extractNumbers(ascii)) {
    if (ALWAYS_ALLOWED.has(n) || evidence.has(n)) continue;
    // Block 3+ digit ungrounded numbers (e.g., invented prices like 1900 or forged 4321).
    if (Math.abs(n) >= 100) bad.push(n);
  }
  return [...new Set(bad)];
}

/**
 * FASALYTICS prices are INR per QUINTAL. A model can restate a verified number with the wrong
 * unit ("₹3,000 per kg"), which the numeric check cannot see. Any per-kg/ton/bag-style price
 * phrase is therefore rejected (English, Hindi and Marathi).
 */
const WRONG_UNIT_PATTERNS = [
  /\bper\s+(?:kg|kgs|kilo|kilos|kilogram|kilograms|ton|tons|tonne|tonnes|bag|bags|sack|sacks|piece|dozen|maund|mound|munn)\b/i,
  /\/\s*(?:kgs?|kilos?|kilograms?|tons?|tonnes?|bags?|sacks?|maunds?)\b/i,
  /(?:₹|rs\.?|inr)\s*[\d,]+(?:\.\d+)?\s*(?:a|for\s+1)\s*(?:kg|kgs|kilo|kilogram|ton|tonne|bag|sack)\b/i,
  /(?:प्रति|प्र\.|दर)\s*(?:किलो|किग्रा|किलोग्राम|टन|मण|बोरी|पोती|बॅग|गोणी|थैला|कट्टा)/u,
  /\/\s*(?:किलो|किग्रा|किलोग्राम|टन|बोरी|पोती|बॅग|गोणी|थैला|कट्टा)/u,
];

/**
 * Agronomic safety guard for known harmful/misleading recommendations caught in evaluation.
 * Example (M16.9): washing onions before storage dramatically raises rot/fungal spoilage risk;
 * harvested onions must be dry-cured and kept dry with good ventilation.
 */
const UNSAFE_AGRONOMY_PATTERNS = [
  {
    code: 'wash_onions_before_storage',
    // Matches "wash onions" / "wash harvested onions" unless clearly negated ("do not wash", "never wash").
    re: /\b(?:onions?)\b[^.\n]{0,50}\b(?:wash(?:ed|ing)?|rinse(?:d|ing)?)\b|\b(?:wash(?:ed|ing)?|rinse(?:d|ing)?)\b[^.\n]{0,50}\b(?:onions?)\b/i,
    negation: /\b(?:do not|don't|never|avoid|without)\s+(?:wash(?:ing)?|rinse(?:ing)?)\b/i,
  },
  {
    code: 'wash_onions_before_storage_hi',
    re: /(?:प्याज़|प्याज)[^।\n]{0,40}(?:धोना|धोकर|धोएं|धोयें|धुलाई)|(?:धोना|धोकर|धोएं|धोयें)[^।\n]{0,40}(?:प्याज़|प्याज)/u,
    negation: /(?:मत\s*धो|न\s*धो|नहीं\s*धो|धोने\s*से\s*बचें)/u,
  },
  {
    code: 'wash_onions_before_storage_mr',
    re: /(?:कांदे|कांदा|कांद्या)[^।\n]{0,45}(?:धुणे|धुवा|धुवून|धुऊन|पाण्याने\s*स्वच्छ)|(?:धुणे|धुवा|धुवून|धुऊन|पाण्याने\s*स्वच्छ)[^।\n]{0,45}(?:कांदे|कांदा|कांद्या)/u,
    negation: /(?:धुऊ\s*नका|धुवू\s*नका|धुणे\s*टाळा|पाण्याने\s*धुऊ\s*नका)/u,
  },
];

/**
 * Checks model-written agricultural text for known harmful or misleading advice.
 *
 * @param {string} answer
 * @returns {string[]} Rule codes triggered (empty means safe).
 */
export function findUnsafeAgronomicAdvice(answer) {
  const text = String(answer ?? '');
  const hits = [];
  for (const rule of UNSAFE_AGRONOMY_PATTERNS) {
    // Check sentence-by-sentence so a negation in one sentence does not mask bad advice in another.
    const clauses = text.split(/(?<=[.!?।])\s+|\n+/);
    const bad = clauses.some((clause) => rule.re.test(clause) && !rule.negation.test(clause));
    if (bad) hits.push(rule.code);
  }
  return hits;
}

/**
 * @param {string} answer
 * @returns {boolean} true when the text prices anything in a unit other than quintal.
 */
export function hasWrongPriceUnit(answer) {
  return WRONG_UNIT_PATTERNS.some((re) => re.test(String(answer)));
}
