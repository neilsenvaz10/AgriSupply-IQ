/**
 * Deterministic, conservative name matching for the Copilot's `resolve_entities` tool (M17.10 / D3).
 *
 * Rules (so that two different mandis are never merged):
 *  - NO fuzzy similarity, edit distance, phonetics or transliteration guessing.
 *  - A mandi is matched only when it is named EXACTLY (case/punctuation/accent-insensitive), or when EVERY word
 *    the farmer typed appears as a whole word in the canonical name ("ahmedabad chimanbhai patal" is contained
 *    in "Ahmedabad(Chimanbhai Patal Market Vasana)").
 *  - Matches are reported as candidates with their state. More than one candidate is flagged ambiguous and the
 *    caller must ask the farmer; the tool never picks one.
 *  - Crop names resolve only through a small fixed alias table (EN/HI/MR/Hinglish spellings of Potato, Onion,
 *    Wheat, Tomato).
 */

/**
 * Lower-cases, removes Latin diacritics, turns punctuation into spaces and collapses whitespace. Devanagari
 * letters and vowel signs are kept as they are.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeName(raw) {
  return (
    String(raw ?? '')
      .normalize('NFD')
      // Strip accents from Latin letters only; Devanagari vowel signs and nukta must survive.
      .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
      .normalize('NFC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
      .trim()
  );
}

/** @param {unknown} raw @returns {string[]} */
export function nameTokens(raw) {
  const n = normalizeName(raw);
  return n === '' ? [] : n.split(' ');
}

/** Alias spelling -> canonical crop name (matches the `commodities.name` values, case-insensitively). */
const CROP_ALIASES = /** @type {Record<string, string[]>} */ ({
  Potato: [
    'potato',
    'potatoes',
    'aloo',
    'aalu',
    'alu',
    'aaloo',
    'batata',
    'batate',
    'आलू',
    'बटाटा',
    'बटाटे',
  ],
  Onion: [
    'onion',
    'onions',
    'pyaz',
    'pyaaz',
    'pyaj',
    'piyaz',
    'pyaaj',
    'kanda',
    'kande',
    'प्याज',
    'प्याज़',
    'कांदा',
    'कांदे',
  ],
  Wheat: ['wheat', 'gehu', 'gehun', 'gahu', 'gehoon', 'गेहूं', 'गेहूँ', 'गहू'],
  Tomato: ['tomato', 'tomatoes', 'tamatar', 'टमाटर', 'टोमॅटो', 'टोमॅटो'],
});

const ALIAS_LOOKUP = new Map(
  Object.entries(CROP_ALIASES).flatMap(([canonical, aliases]) =>
    aliases.map((a) => [normalizeName(a), canonical]),
  ),
);

/**
 * @param {unknown} raw
 * @returns {string | null} The canonical crop name for a known spelling, else null (the caller then tries an
 *   exact database name match).
 */
export function resolveCropAlias(raw) {
  return ALIAS_LOOKUP.get(normalizeName(raw)) ?? null;
}

/**
 * Finds canonical markets whose name contains EVERY word of `query` as a whole word (exact equality is handled
 * by the caller first and takes precedence).
 *
 * @template {{ name: string }} T
 * @param {string} query
 * @param {T[]} candidates
 * @param {number} [limit]
 * @returns {T[]}
 */
export function matchAllWords(query, candidates, limit = 10) {
  const wanted = nameTokens(query);
  if (wanted.length === 0) return [];
  /** @type {T[]} */
  const out = [];
  for (const cand of candidates) {
    const have = new Set(nameTokens(cand.name));
    if (wanted.every((w) => have.has(w))) {
      out.push(cand);
      if (out.length >= limit) break;
    }
  }
  return out;
}
