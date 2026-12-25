/**
 * Selected-context prefetch (M17.10 / D3).
 *
 * M17.9 finding: with a crop and mandis selected in the context panel, the model replied "which mandis?" in
 * 0 of 12 samples even though their UUIDs were in the prompt. Instead of hoping the model uses them, the
 * server now fetches the verified data for the farmer's OWN selection (read-only tools, same validation as
 * a model-issued call) and puts the results in the conversation before the model answers.
 *
 * Safety properties:
 *  - Only ids the farmer selected and the API already validated are used; nothing is invented or guessed.
 *  - Runs only when a crop AND at least one mandi are selected AND the question asks for market data.
 *  - General farming questions ("should I wash onions?") never trigger a fetch.
 *  - Results are added as ordinary tool results, so numeric grounding and server-built cards still apply.
 *
 * Pure planning functions; execution stays in the route.
 */

const DEVA = '\\u0900-\\u097f';
const L = `(?<![\\w${DEVA}])`;

/** Forecast / outlook words (EN, Hinglish, HI, MR). Checked first so "next 7 days" is a forecast, not a window. */
const FORECAST = new RegExp(
  `${L}(?:forecasts?|forecasting|predict\\w*|outlook|projection|next\\s+\\d+\\s*(?:days?|din)|\\d+[- ]?day|bhavishya\\w*|andaz\\w*|aane\\s+wale|aage)|पूर्वानुमान|अनुमान|भविष्य|अंदाज|आने\\s*वाले|येत्या|पुढील`,
  'iu',
);

/** The farmer is asking about a past window (week, month, average, trend), which the model should handle. */
const WINDOW = new RegExp(
  `${L}(?:week|weeks|month|months|average|avg|trend|last\\s+\\d+|hafte|hafta|mahine|mahina|saptah)|सप्ताह|हफ्ते|हफ़्ते|हफ्ता|महीने|महिना|औसत|आठवडा|आठवड्यात|सरासरी|दिनों|दिवसात`,
  'iu',
);

/** Comparison / "which is higher" wording. */
const COMPARE = new RegExp(
  `${L}(?:compar\\w*|versus|vs|higher|lower|better|best|cheaper|difference|differ|tulna|antar|zyada|jyada|kahan|kaunsi|kaun\\s*si|kon\\s*si)|तुलना|तुलनात्मक|अंतर|ज्यादा|ज़्यादा|अधिक|कहाँ|कहां|कौन\\s*सी|किस\\s*मंडी|फरक|जास्त|कुठे|कोणत्या|कोणती`,
  'iu',
);

/** Price / report-date wording. */
const PRICE = new RegExp(
  `${L}(?:price|prices|pricing|rate|rates|cost|latest|today|current|fresh\\w*|report|how\\s+old|bhav|bhaw|bhaav|daam|dam|dar|kimat|kimmat|aaj|ajka|taza|taaza)|भाव|भावाची|भावात|कीमत|क़ीमत|दाम|मूल्य|रेट|किंमत|किमत|दर|ताज़ा|ताजा|आज|आजचा|आजचे|रिपोर्ट|अहवाल|तारीख|तारिख`,
  'iu',
);

/**
 * @param {string} question
 * @returns {'forecast' | 'compare' | 'price' | null} What market data the question asks for, or null when it is
 *   not a market-data question (general farming, small talk, ...).
 */
export function detectDataIntent(question) {
  const q = String(question ?? '').normalize('NFC');
  if (FORECAST.test(q)) return 'forecast';
  if (WINDOW.test(q)) return null; // the model picks a window summary itself
  if (COMPARE.test(q)) return 'compare';
  if (PRICE.test(q)) return 'price';
  return null;
}

/**
 * @typedef {{ name: 'get_mandi_forecast' | 'compare_mandis' | 'get_latest_mandi_price', args: Record<string, unknown> }} PrefetchStep
 */

/**
 * @param {{ question: string, commodity_id: string | null, market_ids: string[] }} input
 * @returns {PrefetchStep[]} Zero or one read-only tool call to run before the model answers.
 */
export function planContextPrefetch(input) {
  if (!input.commodity_id || input.market_ids.length === 0) return [];
  const kind = detectDataIntent(input.question);
  if (!kind) return [];
  const commodity_id = input.commodity_id;
  if (kind === 'forecast') {
    // One forecast: the first selected mandi (its name is in the tool result and the model says so).
    return [
      {
        name: 'get_mandi_forecast',
        args: { commodity_id, market_id: /** @type {string} */ (input.market_ids[0]) },
      },
    ];
  }
  if (input.market_ids.length >= 2) {
    return [
      { name: 'compare_mandis', args: { commodity_id, market_ids: input.market_ids.slice(0, 5) } },
    ];
  }
  return [
    {
      name: 'get_latest_mandi_price',
      args: { commodity_id, market_id: /** @type {string} */ (input.market_ids[0]) },
    },
  ];
}

// ---------------------------------------------------------------------------------------------
// "Do not ask the farmer to repeat what they already selected"
// ---------------------------------------------------------------------------------------------

const ASK_MANDI = [
  /\b(?:which|what)\s+(?:two\s+|specific\s+|particular\s+|exact\s+)?(?:mandis?|markets?)\b/i,
  /\b(?:names?|ids?)\s+(?:\(or\s+ids?\)\s+)?of\s+the\s+(?:two\s+|specific\s+)?(?:mandis?|markets?)/i,
  /\b(?:tell|let)\s+me\s+(?:know\s+)?(?:which|the\s+names?|the\s+mandis?)/i,
  /\bneed\s+(?:to\s+know\s+)?(?:which|the\s+(?:specific\s+)?(?:mandi|market))/i,
  /\b(?:uuid|market\s+id|mandi\s+id|identifier)\b/i,
  /(?:कौन\s*सी|किस|कौनसी)\s*(?:दो\s*)?मंडी|मंडियों\s*के\s*नाम|मंडी\s*का\s*नाम|यूयूआईडी|UUID|पहचान\s*(?:कोड|संख्या)|फ़ासल/u,
  /कोणत्या\s*(?:दोन\s*)?मंडी|कोणती\s*मंडी|मंडीचे\s*नाव|मंड्यांची\s*नावे|मंड्यांचे\s*नाव|ओळख\s*(?:क्रमांक|कोड)/u,
];
const ASK_CROP = [
  /\b(?:which|what)\s+(?:crop|commodity|vegetable)\b/i,
  /\bneed\s+to\s+know\s+which\s+crop/i,
  /(?:कौन\s*सी|किस)\s*फसल/u,
  /कोणत्या\s*पिका|कोणते\s*पीक/u,
];

const REQUEST_CUES =
  /\b(?:tell me|let me know|please (?:tell|provide|specify|share|give|confirm)|could you|can you|would you|i need|need to know|share the|provide the)\b|बताइए|बताएं|बताएँ|बता\s*सकते|बताओ|चाहिए|सांगा|सांगाल|सांगू\s*शकता|कळवा|हवे\b|कृपया/iu;

/**
 * True when the answer asks the farmer for a mandi or crop that they have ALREADY selected. Such an answer is
 * rejected (the route then falls back to the deterministic engine, which answers from the selection).
 *
 * @param {string} answer
 * @param {{ commodity_id: string | null, market_ids: string[] }} selection
 */
export function asksForSuppliedContext(answer, selection) {
  const text = String(answer ?? '').normalize('NFC');
  // Only sentences that actually ask the farmer something ("?" or an explicit request) count.
  const asking = text
    .split(/(?<=[.!?।？])\s+|\n+/)
    .filter((sentence) => /[?？]/.test(sentence) || REQUEST_CUES.test(sentence));
  if (asking.length === 0) return false;
  const joined = asking.join(' ');
  if (selection.market_ids.length > 0 && ASK_MANDI.some((re) => re.test(joined))) return true;
  if (selection.commodity_id && ASK_CROP.some((re) => re.test(joined))) return true;
  return false;
}
