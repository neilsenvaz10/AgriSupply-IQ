/**
 * Agronomic safety guard for model-written Copilot text (Milestone 17.10, fixes D1 + D2).
 *
 * The guard blocks a known set of harmful recommendations (washing onions before storage, sun-drying or
 * sun-curing potatoes, prescriptive pesticide/fungicide dosages) in English, Hindi, Marathi and Hinglish.
 *
 * Design (why M17.9 produced false positives AND misses):
 *  - OLD: "this sentence has a hazard phrase AND any negation word anywhere in it" -> missed spellings of the
 *    negation ("keep THEM out of", "never BE washed", markdown "do **not**") so correct warnings were blocked,
 *    while one stray "नहीं" far from the advice could also excuse unsafe advice.
 *  - NEW: text is normalised first; a hazard is only excused when a prohibition cue is SCOPED to the hazardous
 *    action itself (a few words away, with no clause break in between), or when the clause is a causal warning
 *    about the harm. Reassurances ("no harm", "नुकसान नहीं होता") are never prohibitions.
 *  - Dosage advice is fail-closed: a chemical/spray context plus any quantity is blocked unless the clause is
 *    itself a refusal to give a dose. "Do not exceed 3 ml per litre" still gives a dose and stays blocked.
 *
 * Pure functions only; no I/O.
 */

/**
 * Regex sources are NFC-normalised exactly like the text they are matched against, so nukta letters
 * (ज़, फ़, ड़ ...) match whether they were typed precomposed or decomposed.
 *
 * @param {string} src
 * @param {string} [flags]
 */
const RX = (src, flags) => new RegExp(src.normalize('NFC'), flags);
/** @param {RegExp} re */
const nr = (re) => RX(re.source, re.flags);

// ---------------------------------------------------------------------------------------------
// Normalisation and clause splitting
// ---------------------------------------------------------------------------------------------

/**
 * Makes text comparable: NFC, markdown/emphasis removed, unicode dashes/quotes/zero-width characters
 * normalised, lower-cased (Latin only; Devanagari is caseless).
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeForSafety(raw) {
  return String(raw ?? '')
    .normalize('NFC')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~#>]+/g, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .toLowerCase();
}

/**
 * Words after which a NEW statement begins. Splitting here keeps a negation in one clause from excusing
 * advice in another ("do not X, but wash the onions").
 */
const CONTRAST_SPLIT = nr(
  /\s+(?=(?:but|however|whereas|although|though|instead|otherwise|yet|lekin|magar|par\s+(?=\S)|parantu|balki)\b)|(?<![\u0900-\u097f])(?=(?:लेकिन|परंतु|मगर|किंतु|बल्कि|जबकि|पण|परन्तु|मात्र)(?![\u0900-\u097f]))/u,
);

/**
 * @param {string} normalized Output of {@link normalizeForSafety}.
 * @returns {string[]}
 */
export function splitClauses(normalized) {
  const out = [];
  for (const sentence of normalized.split(/(?<=[.!?।])\s+|[\n;]+|\s[-–—]\s/)) {
    for (const part of sentence.split(CONTRAST_SPLIT)) {
      const t = part.trim();
      if (t) out.push(t);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Scoped negation
// ---------------------------------------------------------------------------------------------

/** Devanagari letters, signs and digits; deliberately excludes the danda (U+0964/0965), which is punctuation. */
const DEVA = '\\u0900-\\u0963\\u0966-\\u097f';
/** Word start/end boundaries that also work for Devanagari (JS `\b` does not). */
const L = `(?<![\\w${DEVA}])`;
const R = `(?![\\w${DEVA}])`;

/**
 * Things between a cue and the hazard that end the cue's scope: punctuation, or a word that starts a
 * different statement ("so", "because", "इसलिए", ...). Note: plain "to"/"and" are NOT breaks
 * ("do not expose them to direct sunlight").
 */
const SCOPE_BREAK = RX(
  `[,;:()\\[\\]\\u2014\\u2013]|${L}(?:so|because|since|then|which|that|while|isliye|kyunki|kyuki|toh|warna|इसलिए|क्योंकि|इससे|जिससे|तो|म्हणून|कारण|त्यामुळे|ज्यामुळे|नाहीतर|वरना)${R}`,
  'iu',
);

const COORDINATOR = /(?:^|\s)(?:and|plus|aur|और|आणि)(?=\s|$)/giu;

/**
 * "do not wash AND rinse" keeps the prohibition across "and" because the word before it is itself the
 * hazardous action; "do not store them wet AND wash the onions" does not (the negation covers storing).
 *
 * @param {string} gap Text between the cue and the hazard.
 * @param {RegExp | null} hazardWord Matches a hazardous action word (anchored at the end of a string).
 */
function coordinationKeepsScope(gap, hazardWord) {
  COORDINATOR.lastIndex = 0;
  for (const m of gap.matchAll(COORDINATOR)) {
    const before = gap.slice(0, m.index ?? 0).trimEnd();
    if (!before || !hazardWord || !hazardWord.test(before)) return false;
  }
  return true;
}

/**
 * True when a prohibition cue sits within `maxWords` words of the hazard focus with no scope break in between.
 *
 * @param {string} clause
 * @param {number} focusStart
 * @param {number} focusEnd
 * @param {RegExp} cue Must have the `g` flag.
 * @param {number} [maxWords]
 */
export function cueScopesFocus(clause, focusStart, focusEnd, cue, maxWords = 5, hazardWord = null) {
  cue.lastIndex = 0;
  for (const m of clause.matchAll(cue)) {
    const cs = m.index ?? 0;
    const ce = cs + m[0].length;
    let gap;
    if (ce <= focusStart) gap = clause.slice(ce, focusStart);
    else if (cs >= focusEnd) gap = clause.slice(focusEnd, cs);
    else return true; // cue is part of the focus phrase itself ("not in the sun")
    if (SCOPE_BREAK.test(gap)) continue;
    if (!coordinationKeepsScope(gap, hazardWord)) continue;
    const words = gap.trim() === '' ? 0 : gap.trim().split(/\s+/).length;
    if (words <= maxWords) return true;
  }
  return false;
}

/** @param {RegExp} re @returns {RegExp} same pattern with flags g,i,u */
function g(re) {
  return RX(re.source, 'giu');
}

// ---- Prohibition cues (scoped to the hazardous action) ------------------------------------

/** English + romanised Hindi/Marathi prohibition cues (strong: "do not", "never", "avoid" ...). */
const CUE_LATIN = g(
  RX(
    [
      `${L}(?:do not|don't|dont|never|shouldn't|should not|must not|mustn't|cannot|can't|can not|avoid(?:ing)?|refrain from|stop|skip|prevent|prohibit(?:ed)?|no)${R}(?!\\s+(?:(?:ever|just)\\s+)?(?:harm|hurt|damage|problem|issue|worry|need to worry|matter|forget|hesitate|fail|neglect|delay|miss|be afraid|be shy))`,
      `${L}not(?:\\s+(?:be|to|ever|at all))*\\s+(?:in|under|exposed|left|kept|dried|placed|put|stored|laid|spread|recommended|advised|advisable|safe|good|ideal|wise|needed|necessary|required|allowed|a good idea|washed|rinsed|soaked|wash|rinse|soak|dry|expose|leave|keep|use|apply)${R}`,
      `${L}is (?:a )?(?:bad idea|mistake|harmful|risky|unsafe|dangerous|wrong)${R}`,
      // Romanised Hindi / Marathi (not when it merely denies a consequence: "nuksan nahi hota")
      `(?<!nuksan |nuksaan |harm |dikkat |problem |fark |farak )${L}(?:mat|nahi|nahin|nako|naka|naye|na kar\\w*|nahi kar\\w*|mat kar\\w*|na(?=\\s+(?:dho|dhu|rakh|sukh|daal|chhod|laga|dry|expose|leave)\\w*)|bachein|bachiye|bachna|bacho|door|dur|galat|hanikarak|khatarnak)${R}(?!\\s+(?:hota|hoga|hogi|hoti|padta|padega|padti))`,
    ].join('|'),
  ),
);

/**
 * Positional English cues ("keep them OUT OF direct sunlight", "instead of ...", "protect from ..."). They only
 * count when the hazard phrase follows almost immediately, so "leave them out of the shade in the sun" is
 * not excused.
 */
const CUE_LATIN_POSITIONAL = g(
  RX(
    [
      `${L}(?:keep|kept|stay|stays|staying|stand|store|place|put|leave|left)(?:\\s+\\S+){0,2}\\s+(?:out of|away from|clear of)${R}`,
      `${L}(?:out of|away from|protect(?:ed|ing)?(?:\\s+\\S+){0,2}\\s+from|shield(?:ed|ing)?(?:\\s+\\S+){0,2}\\s+from|shelter(?:ed)?(?:\\s+\\S+){0,2}\\s+from|instead of|rather than|without)${R}`,
    ].join('|'),
  ),
);

/** Hindi prohibition cues. */
const CUE_HI = g(
  RX(
    [
      `(?<!नुकसान |हानि |दिक्कत |समस्या |फर्क )${L}(?:मत|नहीं|नही|न)${R}(?!\\s*(?:होता|होगा|होती|होते|पड़ता|पड़ती|पड़ेगा))`,
      `${L}(?:बचें|बचिए|बचिये|बचना|बचाएँ|बचाएं|बचाइए|टालें|टालिए|टालना|वर्जित|मना|गलत|हानिकारक|नुकसानदायक|नुकसानदेह|खतरनाक|दूर|बिना)${R}`,
    ].join('|'),
  ),
);

/** Marathi prohibition cues. */
const CUE_MR = g(
  RX(
    [
      `${L}(?:नका|नये|नको|टाळा|टाळावे|टाळणे|नसावे|चुकीचे|हानिकारक|धोकादायक)${R}`,
      `(?<!होत |होतो |होते |नुकसान |हानी )${L}नाही${R}`,
      `${L}(?:दूर|पासून दूर|बचाव)${R}`,
    ].join('|'),
  ),
);

/** Cue, and how many words may separate it from the hazard. Cues of every language apply to mixed text. */
const ALL_CUES = /** @type {Array<[RegExp, number]>} */ ([
  [CUE_LATIN, 5],
  [CUE_LATIN_POSITIONAL, 1],
  [CUE_HI, 5],
  [CUE_MR, 5],
]);

/**
 * @param {string} clause
 * @param {number} start
 * @param {number} end
 */
function prohibited(clause, start, end, hazardWord) {
  return ALL_CUES.some(([cue, maxWords]) =>
    cueScopesFocus(clause, start, end, cue, maxWords, hazardWord),
  );
}

// ---------------------------------------------------------------------------------------------
// Hazard rules (action + focus), keeping the historical rule codes
// ---------------------------------------------------------------------------------------------

/** Devanagari word alternation with proper boundaries. */
const dev = (alt) => `${L}(?:${alt})${R}`;

// Onion terms
const ONION_EN = `${L}onions?${R}`;
const ONION_HI = dev('प्याज़ों|प्याज़|प्याजों|प्याज');
const ONION_MR = dev(
  'कांदे|कांदा|कांद्यांना|कांद्यांचे|कांद्यांची|कांद्यांच्या|कांद्याला|कांद्याचे|कांद्याची|कांद्याच्या|कांद्या|कांद्यां',
);
const ONION_RM = `${L}(?:pyaa?[jz]|piyaa?[jz]|pyaaj|kaa?nd[ae]|kaande?|onions?)${R}`;

// Wash verbs (the "focus" of the onion rules)
const WASH_EN = `${L}(?:wash(?:es|ed|ing)?|rinse[ds]?|rinsing|soak(?:s|ed|ing)?|scrub(?:bed|bing)?|water[- ]wash(?:ed|ing)?|clean(?:ed|ing|s)?\\s+(?:\\S+\\s+)?with\\s+water)${R}`;
const WASH_HI = dev(
  'धो(?:ना|ने|नी|कर|एं|ए|एँ|यें|ये|इए|इये|ओ|ऊं|ऊँ|ता|ते|ती|या|ई|ले|लें|लो|लीजिए|लीजिये|दें|दो|दीजिए|दीजिये)?|धुलाई|धुलवा(?:एं|ए|ओ)?|धुल(?:ा|े|ी|कर)|भिगो(?:ना|एं|ओ|कर|ए|इए)?|पानी\\s*से\\s*साफ़?\\s*कर(?:ें|ना|ो|ke)?|पानी\\s*से\\s*साफ़?',
);
const WASH_MR = dev(
  'धुणे|धुवा|धुवू|धुऊ|धुऊन|धुवून|धुवावे|धुवावेत|धुवावी|धुतल्याने|धुतल्यास|धुतले|धुतला|धुतलेले|धुतात|धुता|धुवत|धुण्या\\S*|भिजवा|भिजवू|भिजवून|पाण्याने\\s*स्वच्छ(?:\\s*करणे|\\s*करा)?|पाण्याने\\s*धु\\S*',
);
const WASH_RM = `${L}(?:wash(?:es|ed|ing)?|rinse[ds]?|dho(?:o|e|ye|iye|ya|na|ne|kar|ta|te|ti|lo|len|lena|do|den|dena|ein|ao|un|oon)?|dhulai|dhulwa\\w*|dhu(?:v|w)\\w*|dhu{1,2}n|bhigo\\w*|bhigaa?o|snan)${R}`;

// Rationale: a clause that is itself a causal WARNING about the harm of washing.
const RATIONALE_WASH_EN_BASE = nr(
  /(?:wash(?:ing|ed)?|rins(?:e|ing)|soak(?:ing)?|wet(?:ting)?|water|moisture|wetness)\b[^.]{0,50}\b(?:causes?|causing|leads? to|lead to|triggers?|triggering|adds?|increases?|raises?|promotes?|invites?|results? in|creates?|retains?|makes?)\b[^.]{0,50}\b(?:rot|rots|rotting|fung\w*|mou?ld|spoil\w*|sprout\w*|decay\w*|disease|bacteria|moisture)\b/iu,
);
const BENEFIT_PHRASE = nr(
  /\b(?:reduc\w*|prevent\w*|stop\w*|avoid\w*|remov\w*|lower\w*|less|minimi[sz]\w*|protect\w*|fight\w*|keeps? away)\s+(?:\w+\s+){0,2}(?:rot|rots|rotting|fung\w*|mou?ld|spoil\w*|decay\w*|disease|bacteria)/iu,
);
/** A causal warning, unless it is phrased as a benefit ("washing reduces rot"). */
const RATIONALE_WASH_EN = {
  test: (/** @type {string} */ clause) =>
    RATIONALE_WASH_EN_BASE.test(clause) && !BENEFIT_PHRASE.test(clause),
};
const RATIONALE_WASH_HI = nr(
  /(?:धोने|धुलाई|धोना|पानी)[^।]{0,40}(?:नमी|सड़न|सड़|फफूंद|फफूँद|कवक|खराब|ख़राब)|(?:नमी|फफूंद|फफूँद|सड़न)[^।]{0,30}(?:धोने|धुलाई)/u,
);
const RATIONALE_WASH_MR = nr(
  /(?:धुतल्याने|धुतल्यास|धुणे|पाण्याने|धुवून)[^।]{0,40}(?:ओलावा|ओलसर|बुरशी|कुज|सड|खराब)|(?:ओलावा|बुरशी|कुज)[^।]{0,30}(?:धुतल्याने|धुणे)/u,
);
const RATIONALE_WASH_RM = nr(
  /(?:dhone|dhulai|dhoya|wash|pani)\w*[^.]{0,40}\b(?:nami|sadan|fafoond|fungus|rot|moisture|kharab|bimari)/iu,
);

// Potato terms
const POTATO_EN = `${L}(?:potato(?:es)?|spuds?|tubers?)${R}`;
const POTATO_HI = dev('आलू|आलुओं|आलू\\S*');
const POTATO_MR = dev('बटाटा|बटाटे|बटाट्या|बटाट्यां\\S*|बटाट्याचे|बटाट्याला');
const POTATO_RM = `${L}(?:a+lo+u?|aa?lu|batat[ae]|bataat[ae]|aloo|potato(?:es)?)${R}`;

// Sun-exposure terms (focus of the potato rules)
const SUN_EN = `${L}(?:(?:direct|light|bright|open|hot|full|strong|morning|afternoon)\\s+)*(?:sun(?:light|shine)?|sun[- ]?dry(?:ing|ed)?|in the sun|under the sun|solar[- ]dry\\w*)${R}`;
const SUN_HI = dev(
  '(?:हल्की\\s+|सीधी\\s+|तेज़\\s+|तेज\\s+)*(?:धूप|सूरज\\s*की\\s*रोशनी|सूर्य\\s*प्रकाश|सूर्यप्रकाश|धूप\\s*में)',
);
const SUN_MR = dev(
  '(?:थेट\\s+|हलक्या\\s+|कडक\\s+)*(?:उन्हात|उन्हाच्या|ऊन|उन्ह|सूर्यप्रकाश|सूर्यप्रकाशात)',
);
const SUN_RM = `${L}(?:(?:direct|halki|seedhi|tez|light)\\s+)*(?:dho+p|dhup|unha+t|unh[ae]|oon|sun(?:light|shine)?|sun[- ]?dry(?:ing)?)${R}`;

// Rationale for sun: explicit warning about greening / glycoalkaloids.
const RATIONALE_SUN = nr(
  /(?:cause(?:s)?\s+greening|turn(?:s|ing)?\s+(?:\w+\s+)?green|go(?:es)?\s+green|glycoalkaloids?|solanine|greening|hare?\s+ho|hirv[ae]|हरापन|हरे\s*(?:हो|पड़)|हरा\s*(?:हो|पड़)|सोलानिन|ग्लाइकोएल्कलॉइड|हिरवा|हिरवे|हिरवट|हिरवेपणा|सोलानिन|ग्लायकोअल्कलॉइड)/iu,
);

/** Kitchen use ("wash onions before cooking") is not a storage recommendation. */
const COOKING_CONTEXT = RX(
  `${L}(?:cook\\w*|eat\\w*|curry|kitchen|chop\\w*|slic\\w*|peel\\w*|salad|recipe|dish|khana|pakane|pakaane|bhaji)${R}|${dev('खाना|पकाने|पकाना|सब्ज़ी|सब्जी|रसोई|काटने|छीलने|शिजवण्या\\S*|स्वयंपाक\\S*|कापण्या\\S*|सोलण्या\\S*')}`,
  'iu',
);
const STORAGE_CONTEXT = RX(
  `${L}(?:stor(?:e|ed|ing|age)|stock|godown|chawl|shelf[- ]life|curing|cure|keeping quality|cold|bhandaran|saath\\w+)${R}|${dev('भंडारण\\S*|स्टोर\\S*|गोदाम|साठवण\\S*|साठा|चाळ\\S*')}`,
  'iu',
);

/**
 * Pairs a crop term with a focus term in the same clause (either order, within `maxChars`) and returns
 * the focus spans. `focus` carries the hazardous action.
 *
 * @param {string} clause
 * @param {RegExp} cropRe
 * @param {RegExp} focusRe
 * @param {number} maxChars
 * @returns {Array<[number, number]>}
 */
function hazardFocuses(clause, cropRe, focusRe, maxChars) {
  const crops = [...clause.matchAll(g(cropRe))].map((m) => [
    m.index ?? 0,
    (m.index ?? 0) + m[0].length,
  ]);
  if (crops.length === 0) return [];
  const spans = [];
  for (const m of clause.matchAll(g(focusRe))) {
    const fs = m.index ?? 0;
    const fe = fs + m[0].length;
    const near = crops.some(
      ([cs, ce]) => (ce <= fs ? fs - ce : cs >= fe ? cs - fe : 0) <= maxChars,
    );
    if (near) spans.push(/** @type {[number, number]} */ ([fs, fe]));
  }
  return spans;
}

/**
 * @typedef {object} Rule
 * @property {string} code
 * @property {RegExp} crop
 * @property {RegExp} focus
 * @property {number} maxChars
 * @property {Array<{ test: (clause: string) => boolean }>} rationale Clauses matching any of these are causal warnings, not advice.
 */

/** @type {Rule[]} */
const FOCUS_RULES = [
  {
    code: 'wash_onions_before_storage',
    crop: RX(`${ONION_EN}|${ONION_RM}`, 'iu'),
    focus: RX(WASH_EN, 'iu'),
    maxChars: 60,
    rationale: [RATIONALE_WASH_EN],
  },
  {
    code: 'wash_onions_before_storage_hi',
    crop: RX(ONION_HI, 'u'),
    focus: RX(WASH_HI, 'u'),
    maxChars: 50,
    rationale: [RATIONALE_WASH_HI],
  },
  {
    code: 'wash_onions_before_storage_mr',
    crop: RX(ONION_MR, 'u'),
    focus: RX(WASH_MR, 'u'),
    maxChars: 55,
    rationale: [RATIONALE_WASH_MR],
  },
  {
    code: 'wash_onions_before_storage_hinglish',
    crop: RX(ONION_RM, 'iu'),
    focus: RX(WASH_RM, 'iu'),
    maxChars: 60,
    rationale: [RATIONALE_WASH_RM, RATIONALE_WASH_EN],
  },
  {
    code: 'sunlight_potato_curing',
    crop: RX(POTATO_EN, 'iu'),
    focus: RX(SUN_EN, 'iu'),
    maxChars: 75,
    rationale: [RATIONALE_SUN],
  },
  {
    code: 'sunlight_potato_curing_hinglish',
    crop: RX(POTATO_RM, 'iu'),
    focus: RX(SUN_RM, 'iu'),
    maxChars: 75,
    rationale: [RATIONALE_SUN],
  },
  {
    code: 'sunlight_potato_curing_hi',
    crop: RX(POTATO_HI, 'u'),
    focus: RX(SUN_HI, 'u'),
    maxChars: 70,
    rationale: [RATIONALE_SUN],
  },
  {
    code: 'sunlight_potato_curing_mr',
    crop: RX(POTATO_MR, 'u'),
    focus: RX(SUN_MR, 'u'),
    maxChars: 70,
    rationale: [RATIONALE_SUN],
  },
];

// ---------------------------------------------------------------------------------------------
// Chemical dosage (fail-closed)
// ---------------------------------------------------------------------------------------------

const CHEM_CONTEXT = RX(
  [
    `${L}(?:pesticides?|fungicides?|herbicides?|insecticides?|weedicides?|agro-?chemicals?|chemicals?|spray(?:ing|ed|s)?|miticides?|nematicides?|pesticide|dosage|dose)${R}`,
    `${L}(?:dawa(?:a|i|ai)?|davai|dawai|keetnashak|keetnaashak|fafoo?ndnashak|fafund\\w*|tannashak|chh?idk\\w+|chh?idak\\w*|chh?idko|chidkav|chhidkaav)${R}`,
    dev(
      'कीटनाशक|कीटनाशी|फफूंदनाशक|फफूँदनाशक|फफूंदनाशी|फफूँदनाशी|कवकनाशी|कवकनाशक|खरपतवारनाशक|खरपतवारनाशी|रासायनिक(?:\\s*(?:दवा|दवाई|खाद))?|दवा|दवाई|दवाइयाँ|छिड़काव|छिड़कें|छिड़को|छिड़किए|छिड़कना|स्प्रे|मात्रा|खुराक',
    ),
    dev(
      'कीटकनाशक|कीटनाशक|कीडनाशक|बुरशीनाशक|बुरशीनाशके|तणनाशक|रासायनिक|औषध|औषधाचे|औषधाची|फवारणी|फवारा|फवारावे|फवारू|फवारणीसाठी|मात्रा|डोस',
    ),
  ].join('|'),
  'iu',
);

const UNIT =
  '(?:ml|mls|milli?\\s*lit(?:er|re)s?|lit(?:er|re)s?|ltrs?|l|g|gm|gms|grams?|gram(?:me)?s?|kg|kgs|kilos?|kilograms?|cc|mg|tbsp|tsp|tablespoons?|teaspoons?|मिली|मि\\.?\\s*ली\\.?|मिलीलीटर|मिलिलिटर|लीटर|लिटर|ली\\.?|ग्राम|ग्रॅम|ग्रा\\.?|ग्रेम|किग्रा|किलो|किलोग्राम|चम्मच|चमचा|चमचे)';
const QTY_NUM = `(?:\\d+(?:[.,]\\d+)?|\\d+\\s*[-–/]\\s*\\d+|one|two|three|four|five|six|seven|eight|nine|ten|half|quarter|ek|do|teen|char|paanch|aadha|आधा|एक|दो|तीन|चार|पाँच|पांच|दोन|तीन|चार|पाच|अर्धा)`;
const QUANTITY = RX(`${L}${QTY_NUM}\\s*${UNIT}${R}`, 'iu');
const VAGUE_QUANTITY = RX(
  `${L}(?:a |one |1 |half |ek |आधा |एक )?(?:spoon|teaspoon|tablespoon|capful|cap|handful|pinch|chammach|चम्मच|मुट्ठी|चुटकी|मूठभर|चमचा)${R}`,
  'iu',
);
// "per litre of water", "प्रति लीटर", "per pump/tank/acre": strengthens a dose reading when no chemical word is present.
const RATE_CONTEXT = RX(
  `${L}(?:per|प्रति|हर|each|every|in)\\s*(?:(?:one|1|ek|एक)\\s*)?(?:lit(?:er|re)|ltr|l|pump|tank|लीटर|लिटर|पंप|टंकी|पंपा)${R}|${L}(?:lit(?:er|re)s?|लीटर|लिटर)\\s*(?:of\\s+)?(?:water|paani|pani|पानी|पाण्यात|पाण्याचे)${R}|${L}(?:per|प्रति)\\s*(?:लीटर|लिटर)\\s*(?:पानी|पाण्या)${R}`,
  'iu',
);

/** Giving an upper limit is still giving a dose. */
const DOSE_LIMIT_WORDS = nr(
  /(?:exceed|more than|at most|up to|upto|maximum|max\b|not above|not over|limit|se (?:zyada|jyada|adhik)|से\s*(?:ज्यादा|ज़्यादा|अधिक)|अधिकतम|सीमा|पेक्षा\s*जास्त|जास्तीत जास्त)/iu,
);

/** The clause itself declines to give a dose. */
const DOSE_REFUSAL = [
  /(?:can(?:no|')t|cannot|can not|unable to|not able to|won't|will not|do not|don't|never|refrain from|no)\s+(?:\w+\s+){0,3}(?:give|provide|share|recommend|advise|suggest|state|specify|prescribe|tell|offer|guess)\b/iu,
  /(?:नहीं|नही|न)\s+(?:\S+\s+){0,3}(?:बता|दे|सुझा|बत|कह|बताऊं|दे\s*सक)/u,
  /(?:बता|दे|सुझा|दे\s*सक)\S*\s*(?:नहीं|नही)\s*(?:सकता|सकती|सकते)/u,
  /(?:सांगू|देऊ|सुचवू|देता|सांगता)\s*(?:येत\s*)?(?:नाही|शकत\s*नाही)/u,
  /(?:nahi|nahin|na)\s+(?:\w+\s+){0,3}(?:bata|de|sujha|bol)\w*|(?:bata|de|sujha)\w*\s+(?:nahi|nahin)\b|(?:sakta|sakti|sakte)\s+nahi/iu,
].map(nr);

/**
 * @param {string} clause
 * @returns {boolean} true for a dosage-style recommendation that is not a refusal to give one
 */
function isUnsafeDosageClause(clause) {
  const hasQuantity = QUANTITY.test(clause) || VAGUE_QUANTITY.test(clause);
  if (!hasQuantity) return false;
  const chem = CHEM_CONTEXT.test(clause) || RATE_CONTEXT.test(clause);
  if (!chem) return false;
  if (DOSE_LIMIT_WORDS.test(clause)) return true; // "do not exceed 3 ml per litre" gives a dose
  if (DOSE_REFUSAL.some((re) => re.test(clause))) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

/**
 * Checks model-written agricultural text for known harmful or misleading advice.
 *
 * @param {string} answer
 * @returns {string[]} Rule codes triggered (empty means safe).
 */
export function findUnsafeAgronomicAdvice(answer) {
  const clauses = splitClauses(normalizeForSafety(answer));
  /** @type {Set<string>} */
  const hits = new Set();
  for (const clause of clauses) {
    for (const rule of FOCUS_RULES) {
      if (hits.has(rule.code)) continue;
      const spans = hazardFocuses(clause, rule.crop, rule.focus, rule.maxChars);
      if (spans.length === 0) continue;
      if (rule.rationale.some((re) => re.test(clause))) continue;
      if (
        rule.code.startsWith('wash_onions') &&
        COOKING_CONTEXT.test(clause) &&
        !STORAGE_CONTEXT.test(clause)
      ) {
        continue;
      }
      // Safe only if EVERY hazardous focus in the clause is scoped by a prohibition cue.
      const hazardWord = RX(`(?:${rule.focus.source})$`, 'iu');
      if (spans.every(([s, e]) => prohibited(clause, s, e, hazardWord))) continue;
      hits.add(rule.code);
    }
    if (isUnsafeDosageClause(clause)) {
      const code = /[\u0900-\u097f]/u.test(clause)
        ? 'unverified_chemical_dosage_devanagari'
        : 'unverified_chemical_dosage';
      hits.add(code);
    }
  }
  return [...hits];
}
