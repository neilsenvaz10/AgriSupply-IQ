import { describe, expect, it } from 'vitest';
import {
  asksForSuppliedContext,
  detectDataIntent,
  planContextPrefetch,
} from './contextPrefetch.js';
import { matchAllWords, normalizeName, resolveCropAlias } from './nameMatching.js';

const POTATO = '45aa0bb6-8f5a-472f-bddd-a44c3a2d74b6';
const ONION = 'e6650c5c-bccf-405a-ac48-f394f2d26746';
const M1 = '279b4ec1-a97e-4660-8c0b-5296dac30ed6';
const M2 = '59fd9495-1bb6-41e6-8a46-794690fb1012';

describe('detectDataIntent (D3): market-data questions in EN / HI / MR / Hinglish', () => {
  it('the exact M17.9 failing questions are recognised', () => {
    expect(detectDataIntent('Compare the latest Potato prices between these two mandis.')).toBe(
      'compare',
    );
    expect(detectDataIntent('आरा मंडी में आलू का ताज़ा भाव क्या है?')).toBe('price');
    expect(
      detectDataIntent('What is the AI forecast for Onion at this mandi for the next 7 days?'),
    ).toBe('forecast');
  });

  it('English', () => {
    expect(detectDataIntent('What is the latest price at this mandi?')).toBe('price');
    expect(detectDataIntent('How old is that report?')).toBe('price');
    expect(detectDataIntent('Which mandi has the higher price?')).toBe('compare');
    expect(detectDataIntent('Predict the price for tomorrow')).toBe('forecast');
  });

  it('Hindi', () => {
    expect(
      detectDataIntent(
        'अहमदाबाद और आरा मंडी में आलू का ताज़ा भाव क्या चल रहा है? कहाँ ज़्यादा है?',
      ),
    ).toBe('compare');
    expect(detectDataIntent('आज आलू का दाम क्या है?')).toBe('price');
    expect(detectDataIntent('अगले 7 दिन का पूर्वानुमान बताइए')).toBe('forecast');
  });

  it('Marathi', () => {
    expect(
      detectDataIntent('अहमदाबाद आणि आरा मंडीत बटाट्याचा आजचा भाव किती आहे? कुठे जास्त आहे?'),
    ).toBe('compare');
    expect(detectDataIntent('कांद्याचा आजचा भाव काय आहे?')).toBe('price');
    expect(detectDataIntent('पुढील 7 दिवसांचा अंदाज सांगा')).toBe('forecast');
  });

  it('Hinglish', () => {
    expect(detectDataIntent('Aaj aloo ka bhav kya hai?')).toBe('price');
    expect(detectDataIntent('Dono mandi ki tulna karo')).toBe('compare');
    expect(detectDataIntent('Pyaaz ka bhavishya kaisa hai, next 7 days?')).toBe('forecast');
  });

  it('general farming questions and window summaries are NOT prefetched', () => {
    expect(detectDataIntent('Should I wash my onions before storing them?')).toBeNull();
    expect(detectDataIntent('How do I keep potatoes from sprouting?')).toBeNull();
    expect(detectDataIntent('क्या मैं प्याज़ को पानी से धो दूँ?')).toBeNull();
    expect(detectDataIntent('कांदे साठवण्यापूर्वी पाण्याने धुवावेत का?')).toBeNull();
    expect(detectDataIntent('What was the median price over the last week?')).toBeNull();
    expect(detectDataIntent('Hello')).toBeNull();
  });
});

describe('planContextPrefetch (D3)', () => {
  const base = { commodity_id: POTATO };

  it('compare for two or more selected mandis, with exactly the farmer-selected ids', () => {
    expect(
      planContextPrefetch({ ...base, market_ids: [M1, M2], question: 'Compare these two mandis' }),
    ).toEqual([{ name: 'compare_mandis', args: { commodity_id: POTATO, market_ids: [M1, M2] } }]);
  });

  it('latest price for one selected mandi', () => {
    expect(
      planContextPrefetch({
        ...base,
        market_ids: [M2],
        question: 'आरा मंडी में आलू का ताज़ा भाव क्या है?',
      }),
    ).toEqual([{ name: 'get_latest_mandi_price', args: { commodity_id: POTATO, market_id: M2 } }]);
  });

  it('a price question with several mandis selected compares them all', () => {
    expect(
      planContextPrefetch({
        ...base,
        market_ids: [M1, M2],
        question: 'What is the latest price?',
      })[0]?.name,
    ).toBe('compare_mandis');
  });

  it('forecast uses the first selected mandi and the selected crop', () => {
    expect(
      planContextPrefetch({
        commodity_id: ONION,
        market_ids: [M1, M2],
        question: 'Forecast for the next 7 days?',
      }),
    ).toEqual([{ name: 'get_mandi_forecast', args: { commodity_id: ONION, market_id: M1 } }]);
  });

  it('never fetches without a selected crop AND mandi, and never for non-market questions', () => {
    expect(
      planContextPrefetch({ commodity_id: null, market_ids: [M1], question: 'latest price?' }),
    ).toEqual([]);
    expect(
      planContextPrefetch({ commodity_id: POTATO, market_ids: [], question: 'latest price?' }),
    ).toEqual([]);
    expect(
      planContextPrefetch({ ...base, market_ids: [M1], question: 'Should I wash onions?' }),
    ).toEqual([]);
  });

  it('caps a compare at five mandis', () => {
    const ids = Array.from({ length: 7 }, (_v, i) => `00000000-0000-4000-8000-00000000000${i}`);
    expect(
      planContextPrefetch({ ...base, market_ids: ids, question: 'compare' })[0]?.args.market_ids,
    ).toHaveLength(5);
  });
});

describe('asksForSuppliedContext: never ask for what was already selected', () => {
  const sel = { commodity_id: POTATO, market_ids: [M1, M2] };

  it('rejects the exact M17.9 clarification answers', () => {
    for (const a of [
      'Sure! Could you tell me the names of the two mandis you want to compare for potato prices?',
      'Sure! To compare the latest potato prices, I need the names (or IDs) of the two mandis you want to compare.',
      'I’m ready to pull the AI forecast, but I need to know which mandi (market) you’re interested in. Could you tell me?',
      'आरा मंडी में आलू के ताज़ा भाव के लिए हमें उस मंडी का विशिष्ट पहचान‑कोड (UUID) चाहिए। क्या आप बता सकते हैं?',
      'कृपया सांगा, तुम्हाला कोणत्या मंडीचा भाव हवा आहे?',
    ]) {
      expect(asksForSuppliedContext(a, sel), a).toBe(true);
    }
  });

  it('asks for the crop only when a crop was selected', () => {
    const a =
      'I can look up the latest price, but I need to know which crop you are interested in.';
    expect(asksForSuppliedContext(a, sel)).toBe(true);
    expect(asksForSuppliedContext(a, { commodity_id: null, market_ids: [] })).toBe(false);
  });

  it('allows a normal answer, a describing sentence and a question about something else', () => {
    expect(asksForSuppliedContext('Aarah is ₹300 per quintal lower than Ahmedabad.', sel)).toBe(
      false,
    );
    expect(
      asksForSuppliedContext('The comparison shows which mandi is higher: Ahmedabad.', sel),
    ).toBe(false);
    expect(asksForSuppliedContext('Would you like to see the 7-day forecast as well?', sel)).toBe(
      false,
    );
  });

  it('allows asking which mandi when the farmer selected none', () => {
    expect(
      asksForSuppliedContext('Which mandi do you want to compare?', {
        commodity_id: POTATO,
        market_ids: [],
      }),
    ).toBe(false);
  });
});

describe('name matching: deterministic and never merges distinct mandis', () => {
  const mandis = [
    { id: 'a', name: 'Ahmedabad(Chimanbhai Patal Market Vasana)', state_name: 'GUJARAT' },
    { id: 'b', name: 'Ahmedabad(Naroda)', state_name: 'GUJARAT' },
    { id: 'c', name: 'Pune', state_name: 'MAHARASHTRA' },
    { id: 'd', name: 'Pune(Khadiki)', state_name: 'MAHARASHTRA' },
    { id: 'e', name: 'Aarah', state_name: 'BIHAR' },
  ];

  it('normalizes case, punctuation and accents', () => {
    expect(normalizeName('Ahmedabad(Chimanbhai  Patal)')).toBe('ahmedabad chimanbhai patal');
    expect(normalizeName('Café-Bazar')).toBe('cafe bazar');
    expect(normalizeName('आलू मंडी')).toBe('आलू मंडी');
  });

  it('a name containing every typed word resolves to that single mandi', () => {
    expect(matchAllWords('Ahmedabad Chimanbhai Patal', mandis).map((m) => m.id)).toEqual(['a']);
    expect(matchAllWords('chimanbhai patal market', mandis).map((m) => m.id)).toEqual(['a']);
  });

  it('an ambiguous query returns ALL candidates, never one', () => {
    expect(matchAllWords('Ahmedabad', mandis).map((m) => m.id)).toEqual(['a', 'b']);
    expect(matchAllWords('Pune', mandis).map((m) => m.id)).toEqual(['c', 'd']);
  });

  it('no fuzzy matching: misspellings, partial words and transliterations match nothing', () => {
    expect(matchAllWords('Ahmedabd', mandis)).toEqual([]);
    expect(matchAllWords('Ahmed', mandis)).toEqual([]);
    expect(matchAllWords('Aara', mandis)).toEqual([]);
    expect(matchAllWords('आरा', mandis)).toEqual([]);
    expect(matchAllWords('', mandis)).toEqual([]);
  });

  it('crops resolve only through the fixed alias table', () => {
    expect(resolveCropAlias('आलू')).toBe('Potato');
    expect(resolveCropAlias('Aloo')).toBe('Potato');
    expect(resolveCropAlias('बटाटे')).toBe('Potato');
    expect(resolveCropAlias('प्याज़')).toBe('Onion');
    expect(resolveCropAlias('कांदा')).toBe('Onion');
    expect(resolveCropAlias('gehu')).toBe('Wheat');
    expect(resolveCropAlias('potat')).toBeNull();
    expect(resolveCropAlias('Sweet Potato')).toBeNull();
  });
});
