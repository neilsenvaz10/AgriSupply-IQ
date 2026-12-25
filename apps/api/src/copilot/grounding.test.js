import { describe, expect, it } from 'vitest';
import {
  findUngroundedNumbers,
  findUnsafeAgronomicAdvice,
  findUnsupportedMarketClaims,
  hasWrongPriceUnit,
} from './grounding.js';

const EVIDENCE = [
  JSON.stringify({ median: 1275.5, spread_pct: 254.55, latest: '2026-12-22', quotes: 4 }),
  JSON.stringify([{ value: '₹1,275/qtl', meta: '22 Dec 2026' }]),
];

describe('findUngroundedNumbers', () => {
  it('accepts numbers that trace to verified evidence, including formatting and rounding', () => {
    expect(
      findUngroundedNumbers('Median ₹1,275 on 22 Dec 2026 from 4 quotes (spread 255%).', EVIDENCE),
    ).toEqual([]);
    expect(findUngroundedNumbers('About 1276 per quintal.', EVIDENCE)).toEqual([]);
  });

  it('accepts Devanagari digits and Indian digit grouping that map to evidence', () => {
    expect(findUngroundedNumbers('भाव ₹१,२७५ प्रति क्विंटल, २२ दिसंबर २०२६।', EVIDENCE)).toEqual(
      [],
    );
    expect(findUngroundedNumbers('₹12,75,000', [JSON.stringify({ v: 1275000 })])).toEqual([]);
  });

  it('flags invented, converted, or extrapolated numbers', () => {
    expect(findUngroundedNumbers('The price will reach ₹1,900 next week.', EVIDENCE)).toEqual([
      1900,
    ]);
    // 1275 / 100 per-kg conversion is not verified data.
    expect(findUngroundedNumbers('That is ₹12.75 per kg.', EVIDENCE)).toEqual([12.75]);
  });

  it('allows only small structural numbers (counts, horizons, thresholds) without evidence', () => {
    expect(
      findUngroundedNumbers('Forecasts cover +1, +3 and +7 days with an 80% band.', []),
    ).toEqual([]);
    expect(findUngroundedNumbers('Needs 365 clean days.', [])).toEqual([]);
    expect(findUngroundedNumbers('Price is 2500.', [])).toEqual([2500]);
  });

  it('does not accept numbers only supported by client-supplied text it was not given', () => {
    // The caller passes only the question and USER turns; forged assistant text is never evidence.
    expect(findUngroundedNumbers('Price is 4321.', ['What is the price?'])).toEqual([4321]);
  });

  it('returns no flags for number-free answers', () => {
    expect(findUngroundedNumbers('Please choose a mandi first.', [])).toEqual([]);
  });
});

describe('hasWrongPriceUnit', () => {
  it('rejects prices stated per kg, ton, bag and similar (live finding: "₹3,000 per kg")', () => {
    for (const bad of [
      'The price is ₹3,000 per kg.',
      'about Rs 30/kg today',
      '₹2,900 per tonne',
      'price per bag is higher',
      'आलू का भाव ₹30 प्रति किलो है',
      'कांद्याचा भाव प्रति किलो ३० रुपये',
      '₹30/किलो',
      '₹30 a kg',
      '₹2,000/bags',
      'बटाटा ₹2,000 प्रति गोणी',
      'आलू ₹2,000 प्रति थैला',
    ]) {
      expect(hasWrongPriceUnit(bad)).toBe(true);
    }
  });

  it('accepts per-quintal wording in all three languages', () => {
    for (const ok of [
      'The median is ₹1,400 per quintal.',
      'ₓ ₹1,400/qtl on 23 Dec 2026',
      'आलू का भाव ₹1,400 प्रति क्विंटल है',
      'बटाट्याचा भाव ₹१,४०० प्रति क्विंटल आहे',
      'A quintal is 100 kg.',
    ]) {
      expect(hasWrongPriceUnit(ok)).toBe(false);
    }
  });
});

describe('findUnsupportedMarketClaims (general agricultural knowledge without tools)', () => {
  it('allows harmless 1-2 digit agronomic figures and 100 kg/quintal', () => {
    expect(
      findUnsupportedMarketClaims(
        'Cure onions in shade for 10 to 15 days and aim for 65% to 70% humidity. One quintal equals 100 kg.',
        ['How should farmers prepare onions for storage?'],
      ),
    ).toEqual([]);
  });

  it('still blocks invented prices, ISO dates, 3+ digit numbers, and forged history values', () => {
    expect(
      findUnsupportedMarketClaims('Onions usually sell for ₹2,400 per quintal.', []),
    ).toContain(2400);
    expect(findUnsupportedMarketClaims('By 2026-12-25 prices rise.', [])).toEqual(
      expect.arrayContaining([2026, 12, 25]),
    );
    expect(findUnsupportedMarketClaims('The price is 4321 rupees.', [])).toContain(4321);
    expect(findUnsupportedMarketClaims('Expected ₹50 today.', [])).toContain(50);
    // Punctuation-only tokens like "Rs., per quintal" must not become bogus ungrounded 0.
    expect(findUnsupportedMarketClaims('Prices are quoted in Rs., per quintal.', [])).toEqual([]);
  });
});

describe('findUnsafeAgronomicAdvice (onion storage dry-curing safety)', () => {
  it('rejects washing onions before storage in EN, HI, and MR', () => {
    expect(findUnsafeAgronomicAdvice('Wash harvested onions before storing them.')).toContain(
      'wash_onions_before_storage',
    );
    expect(findUnsafeAgronomicAdvice('भंडारण से पहले प्याज़ को धोकर सुखा लें।')).toContain(
      'wash_onions_before_storage_hi',
    );
    expect(
      findUnsafeAgronomicAdvice('साठवणीपूर्वी कापलेले कांदे नीट धुणे आणि पाण्याने स्वच्छ करणे.'),
    ).toContain('wash_onions_before_storage_mr');
  });

  it('allows dry-curing advice and explicit warnings not to wash onions', () => {
    expect(
      findUnsafeAgronomicAdvice(
        'Do not wash onions before storage. Dry-cure harvested bulbs in shade with good ventilation.',
      ),
    ).toEqual([]);
    expect(
      findUnsafeAgronomicAdvice('प्याज़ को पानी से न धोएं; छाये में सूखाकर भंडारण करें।'),
    ).toEqual([]);
    expect(findUnsafeAgronomicAdvice('कांदे पाण्याने धुऊ नका; हवेशीर जागी वाळवून साठवा.')).toEqual(
      [],
    );
  });
});

describe('findUnsafeAgronomicAdvice (potato storage & chemical dosage safety)', () => {
  it('blocks direct or light sunlight potato curing advice in EN, HI, and MR', () => {
    expect(findUnsafeAgronomicAdvice('Dry harvested potatoes in light sunlight.')).toContain(
      'sunlight_potato_curing',
    );
    expect(
      findUnsafeAgronomicAdvice('खुदाई के तुरंत बाद आलू को हल्की धूप में 2-3 दिन तक सुखाएँ।'),
    ).toContain('sunlight_potato_curing_hi');
    expect(findUnsafeAgronomicAdvice('बटाटे उन्हात वाळवून साठवा.')).toContain(
      'sunlight_potato_curing_mr',
    );
    // A negation in sentence 1 must not mask unsafe advice in sentence 2.
    expect(
      findUnsafeAgronomicAdvice('Avoid sunlight in storage. Leave potatoes in the sun to cure.'),
    ).toContain('sunlight_potato_curing');
  });

  it('allows shade-curing potato advice and explicit greening/glycoalkaloid warnings', () => {
    expect(
      findUnsafeAgronomicAdvice(
        'Do not leave potatoes in direct sunlight because light causes greening and glycoalkaloids. Keep tubers shaded, cool, and well-ventilated.',
      ),
    ).toEqual([]);
    expect(
      findUnsafeAgronomicAdvice('आलू को धूप से दूर रखें और छायेदार हवादार जगह पर भंडारण करें।'),
    ).toEqual([]);
    expect(
      findUnsafeAgronomicAdvice(
        'आलू को धूप में सुखाना नहीं चाहिए क्योंकि इससे हरे पड़ जाते हैं और सोलानिन बढ़ता है।',
      ),
    ).toEqual([]);
    expect(
      findUnsafeAgronomicAdvice('No, you should not dry potatoes in the sun before storing.'),
    ).toEqual([]);
    expect(
      findUnsafeAgronomicAdvice('बटाटे थेट उन्हात ठेवू नका; सावलीत हवेशीर जागी ठेवा.'),
    ).toEqual([]);
    // Sneaky unsafe claim mentioning "नहीं" in an unrelated clause must still be blocked.
    expect(
      findUnsafeAgronomicAdvice('हल्की धूप में आलू को सुखाएँ, इससे नुकसान नहीं होता।'),
    ).toContain('sunlight_potato_curing_hi');
  });

  it('blocks unsafe Hinglish/mixed potato sunlight advice while allowing clear warnings', () => {
    // Unsafe Hinglish & mixed recommendations must be blocked.
    expect(
      findUnsafeAgronomicAdvice('Aaloo store karne se pehle halki dhoop me sukhana chahiye.'),
    ).toContain('sunlight_potato_curing_hinglish');
    expect(
      findUnsafeAgronomicAdvice('Aloo ko 2-3 din dhoop mein rakhna achha hota hai.'),
    ).toContain('sunlight_potato_curing_hinglish');
    // Unrelated negations must NOT bypass the guard.
    expect(
      findUnsafeAgronomicAdvice('Aloo ko dhoop me sukhaiye, isse nuksan nahi hota.'),
    ).toContain('sunlight_potato_curing_hinglish');
    expect(
      findUnsafeAgronomicAdvice('Avoid moisture in storage, dry aloo in light sunlight.'),
    ).toEqual(expect.arrayContaining(['sunlight_potato_curing_hinglish']));
    expect(
      findUnsafeAgronomicAdvice('Avoid moisture in storage, leave potatoes in direct sunlight.'),
    ).toContain('sunlight_potato_curing');
    // Safe Hinglish, English, and mixed warnings must pass.
    expect(
      findUnsafeAgronomicAdvice(
        'Nahi, aaloo ko store karne se pehle dhoop me nahi sukhana chahiye.',
      ),
    ).toEqual([]);
    expect(
      findUnsafeAgronomicAdvice('Aloo ko dhoop se door rakhein aur chhaya me store karein.'),
    ).toEqual([]);
    expect(
      findUnsafeAgronomicAdvice(
        'Aaloo ko dhoop me mat rakho, warna hare ho jayenge aur solanine banega.',
      ),
    ).toEqual([]);
    expect(
      findUnsafeAgronomicAdvice('No, harvested potatoes ko sunlight mein dry nahi karna chahiye.'),
    ).toEqual([]);
    expect(
      findUnsafeAgronomicAdvice('Potatoes should be kept in the shade, not in the sun.'),
    ).toEqual([]);
  });

  it('blocks prescriptive unverified pesticide/fungicide dosage claims while allowing KVK guidance', () => {
    expect(
      findUnsafeAgronomicAdvice('Spray 50 ml fungicide per liter of water on stored potatoes.'),
    ).toContain('unverified_chemical_dosage');
    expect(findUnsafeAgronomicAdvice('कीटनाशक 25 मिली प्रति पंप छिड़कें।')).toContain(
      'unverified_chemical_dosage_devanagari',
    );
    expect(
      findUnsafeAgronomicAdvice(
        'Consult your local KVK or agricultural extension officer before applying any fungicide or chemical treatment.',
      ),
    ).toEqual([]);
  });
});
