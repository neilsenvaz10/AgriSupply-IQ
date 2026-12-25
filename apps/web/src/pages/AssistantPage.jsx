import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MaterialIcon } from '../components/ui/MaterialIcon';
import { RegistrySelect, SearchField } from '../components/ui/controls';
import { InfoBanner, SkeletonCard } from '../components/ui/primitives';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useApiClient } from '../services/api/context';
import { ApiError } from '../services/api/errors';
import { useAuth } from '../services/auth/context';
import {
  useCommodityCatalogue,
  useMarketDirectory,
  useOptionalProfile,
  useStates,
} from '../services/agri';
import {
  COPILOT_LANGUAGES,
  MAX_COPILOT_MARKETS,
  MAX_COPILOT_QUESTION_LENGTH,
  askCopilot,
  buildCopilotHistory,
} from '../services/agri/copilot';

/** Suggested questions per reply language; the keys let follow-ups pick relevant ones. */
const PROMPT_TEXT = {
  en: {
    rain: 'How does rainfall affect onion prices?',
    storage: 'How should farmers prepare onions for storage?',
    msp: 'What is the difference between MSP and mandi prices?',
    compare: 'Compare prices between the selected mandis',
    forecast: 'Explain the AI forecast for the selected mandi',
    fresh: 'How fresh is the latest report date?',
    band: 'How should I interpret an 80% forecast interval?',
  },
  hi: {
    rain: 'बारिश का प्याज़ के भाव पर क्या असर पड़ता है?',
    storage: 'प्याज़ के भंडारण से पहले क्या तैयारी करें?',
    msp: 'MSP और मंडी भाव में क्या अंतर है?',
    compare: 'चुनी हुई मंडियों के भाव की तुलना करें',
    forecast: 'चुनी हुई मंडी का AI पूर्वानुमान समझाइए',
    fresh: 'ताज़ा रिपोर्ट की तारीख क्या है?',
  },
  mr: {
    rain: 'पावसाचा कांद्याच्या भावावर काय परिणाम होतो?',
    storage: 'कांदा साठवणीपूर्वी काय तयारी करावी?',
    msp: 'MSP आणि मंडी भाव यात काय फरक आहे?',
    compare: 'निवडलेल्या मंड्यांच्या भावांची तुलना करा',
    forecast: 'निवडलेल्या मंडीचा AI अंदाज समजावून सांगा',
    fresh: 'ताज्या अहवालाची तारीख कोणती?',
  },
};

/** Which suggestion keys make a useful follow-up after each kind of answer. */
const FOLLOW_UP_KEYS = {
  compare_mandis: ['forecast', 'fresh', 'msp'],
  forecast_explain: ['band', 'compare', 'fresh'],
  eligible_markets: ['forecast', 'compare', 'fresh'],
  freshness_summary: ['compare', 'forecast', 'rain'],
  market_choice_help: ['compare', 'forecast', 'storage'],
  observed_vs_ai: ['compare', 'band', 'forecast'],
  conversational_general: ['rain', 'storage', 'fresh'],
  conversational_grounded: ['forecast', 'compare', 'msp'],
};
const DEFAULT_FOLLOW_UP_KEYS = ['compare', 'msp', 'band'];

/**
 * @param {'auto' | 'en' | 'hi' | 'mr'} language
 * @param {string | null} lastIntent Intent of the latest answer, or null before any answer.
 */
function suggestedPrompts(language, lastIntent) {
  const set = PROMPT_TEXT[language] ?? PROMPT_TEXT.en;
  if (lastIntent) {
    const keys = FOLLOW_UP_KEYS[lastIntent] ?? DEFAULT_FOLLOW_UP_KEYS;
    return keys.map((k) => set[k]).filter(Boolean);
  }
  return Object.values(set);
}

/**
 * Safely renders inline `**bold**` spans as React `<strong>` elements (zero HTML injection).
 *
 * @param {string} text
 * @param {string} keyPrefix
 */
function renderInline(text, keyPrefix) {
  const parts = String(text).split(/(\*\*[^*\n]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={`${keyPrefix}-b-${i}`} className="font-bold text-on-surface">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return part;
  });
}

/**
 * Minimal XSS-safe block renderer for conversational replies: paragraphs, bullet lists,
 * numbered lists, and inline **bold** — never uses dangerouslySetInnerHTML.
 *
 * @param {{ text: string, idPrefix: string }} props
 */
function RichAnswer({ text, idPrefix }) {
  const rawBlocks = String(text ?? '')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  // Coalesce consecutive ordered-list or bullet-list blocks separated by blank lines so
  // numbered lists stay in one continuous <ol> instead of restarting at 1.
  /** @type {Array<{ kind: 'ol' | 'ul' | 'p', items: string[] }>} */
  const groups = [];
  for (const block of rawBlocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trimEnd())
      .filter(Boolean);
    const allBullet = lines.length > 0 && lines.every((l) => /^\s*[-*•]\s+/.test(l));
    const allOrdered = lines.length > 0 && lines.every((l) => /^\s*\d+[.)]\s+/.test(l));
    if (allOrdered) {
      const items = lines.map((l) => l.replace(/^\s*\d+[.)]\s+/, ''));
      const prev = groups[groups.length - 1];
      if (prev && prev.kind === 'ol') prev.items.push(...items);
      else groups.push({ kind: 'ol', items });
    } else if (allBullet) {
      const items = lines.map((l) => l.replace(/^\s*[-*•]\s+/, ''));
      const prev = groups[groups.length - 1];
      if (prev && prev.kind === 'ul') prev.items.push(...items);
      else groups.push({ kind: 'ul', items });
    } else {
      groups.push({ kind: 'p', items: [block] });
    }
  }

  return (
    <div className="space-y-2 break-words font-body-md text-body-md font-medium leading-relaxed text-on-surface">
      {groups.map((group, gIdx) => {
        if (group.kind === 'ul') {
          return (
            <ul key={`${idPrefix}-ul-${gIdx}`} className="list-disc space-y-1 pl-5">
              {group.items.map((item, i) => (
                <li key={`${idPrefix}-li-${gIdx}-${i}`}>
                  {renderInline(item, `${idPrefix}-${gIdx}-${i}`)}
                </li>
              ))}
            </ul>
          );
        }
        if (group.kind === 'ol') {
          return (
            <ol key={`${idPrefix}-ol-${gIdx}`} className="list-decimal space-y-1.5 pl-5">
              {group.items.map((item, i) => (
                <li key={`${idPrefix}-oli-${gIdx}-${i}`}>
                  {renderInline(item, `${idPrefix}-${gIdx}-${i}`)}
                </li>
              ))}
            </ol>
          );
        }
        return (
          <p key={`${idPrefix}-p-${gIdx}`} className="whitespace-pre-line">
            {renderInline(group.items[0] ?? '', `${idPrefix}-${gIdx}`)}
          </p>
        );
      })}
    </div>
  );
}

/**
 * Honest provider label. A fallback answer is never presented as a Groq answer.
 *
 * @param {{ provider_kind: string, model: string | null, fallback_reason: string | null, intent?: string, mode?: string }} data
 */
function providerStatus(data) {
  if (data.provider_kind === 'groq') {
    const isGeneral =
      data.intent === 'conversational_general' || data.mode === 'groq_conversational_general';
    if (isGeneral) {
      return {
        text: 'Groq AI · General',
        title: data.model
          ? `General agricultural explanation written by Groq Cloud (${data.model}); no FASALYTICS market records queried`
          : 'General agricultural explanation; no FASALYTICS market records queried',
        tone: 'bg-tertiary-fixed/50 text-on-tertiary-fixed-variant',
      };
    }
    return {
      text: 'Groq AI · Grounded',
      title: data.model
        ? `Written by Groq Cloud (${data.model}); numbers verified by FASALYTICS`
        : '',
      tone: 'bg-primary/10 text-primary',
    };
  }
  if (data.provider_kind === 'fallback') {
    if (data.fallback_reason === 'rate_limited') {
      return {
        text: 'Rate-limited · Rule-based fallback',
        title:
          'Groq AI hit a brief per-minute rate limit, so the rule-based engine answered from verified data. Wait about 30–60 seconds before another free-form question.',
        tone: 'bg-secondary-container text-on-secondary-container',
      };
    }
    return {
      text: 'Deterministic fallback · Grounded',
      title: 'The AI service was unavailable, so the rule-based engine answered from verified data',
      tone: 'bg-secondary-container text-on-secondary-container',
    };
  }
  return {
    text: 'Deterministic · Grounded',
    title: 'Rule-based answer from verified FASALYTICS records',
    tone: 'bg-primary/10 text-primary',
  };
}

function describeCopilotError(error) {
  if (error instanceof ApiError) {
    if (error.status === 429) {
      return 'Too many questions sent quickly. Please wait a moment and try again.';
    }
    if (error.status === 400) {
      return 'Please enter a plain-text question up to 300 characters without HTML tags.';
    }
    if (error.kind === 'timeout') {
      return 'The assistant took too long to answer. Please retry.';
    }
    if (error.status === 503) {
      return 'The market database is temporarily unavailable. Please retry shortly.';
    }
  }
  return 'Could not reach the grounded assistant right now. Please retry.';
}

/**
 * AI Copilot — conversational market assistant grounded in verified FASALYTICS data.
 * Answers come from Groq (when the server enables it), or from the deterministic engine.
 * Chat history lives in this component's memory only: it is cleared by "Clear chat", sign-out and
 * account switch (the parent remounts this component), and is never stored anywhere.
 * Keeps PreviewBadge and disabled voice control until full release verification passes.
 */
export function AssistantPage() {
  useDocumentTitle('AI Copilot');
  const { status: authStatus, sessionEpoch = 0 } = useAuth();
  return <AssistantPageInner key={`${authStatus}:${sessionEpoch}`} />;
}

function AssistantPageInner() {
  const client = useApiClient();
  const profileQuery = useOptionalProfile();
  const profile = profileQuery.status === 'ready' ? profileQuery.profile : null;

  const catalogue = useCommodityCatalogue();
  const states = useStates();

  const [commodityEdit, setCommodityEdit] = useState(/** @type {string | null} */ (null));
  const [stateEdit, setStateEdit] = useState(/** @type {string | null} */ (null));
  const [marketSearch, setMarketSearch] = useState('');
  const [pickerMarketId, setPickerMarketId] = useState('');
  const [selectedMarkets, setSelectedMarkets] = useState(
    /** @type {Array<{ id: string, name: string, stateName: string }>} */ ([]),
  );
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState(/** @type {Array<any>} */ ([]));
  const [language, setLanguage] = useState(/** @type {'auto' | 'en' | 'hi' | 'mr'} */ ('auto'));
  const [pending, setPending] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [lastFailed, setLastFailed] = useState(
    /** @type {{ id: string, text: string } | null} */ (null),
  );
  const msgSeq = useRef(0);
  const abortRef = useRef(/** @type {AbortController | null} */ (null));

  // Cancel any in-flight answer when leaving the page.
  useEffect(() => () => abortRef.current?.abort(), []);

  const mandiCommodities = useMemo(
    () =>
      catalogue.status === 'ready'
        ? catalogue.data.items.filter((c) => c.coverage.mandi_daily.observations > 0)
        : [],
    [catalogue],
  );
  const profileCommodity = useMemo(() => {
    if (!profile || mandiCommodities.length === 0) return null;
    const byId = new Map(mandiCommodities.map((c) => [c.id, c]));
    for (const c of profile.commodities ?? []) {
      const hit = byId.get(c.id);
      if (hit) return hit;
    }
    return null;
  }, [profile, mandiCommodities]);
  const potato = useMemo(
    () => mandiCommodities.find((c) => c.name.trim().toLowerCase() === 'potato') ?? null,
    [mandiCommodities],
  );

  const commodityId =
    commodityEdit ?? profileCommodity?.id ?? potato?.id ?? mandiCommodities[0]?.id ?? '';
  const stateId = stateEdit ?? profile?.state?.id ?? '';

  const directory = useMarketDirectory({
    stateId,
    q: marketSearch.trim(),
  });

  const commodityOptions = mandiCommodities.map((c) => ({ value: c.id, label: c.name }));
  const stateOptions =
    states.status === 'ready' ? states.data.items.map((s) => ({ value: s.id, label: s.name })) : [];
  const marketOptions =
    directory.status === 'ready'
      ? directory.items.map((m) => ({ value: m.id, label: `${m.name} (${m.state.name})` }))
      : [];

  const addSelectedMarket = () => {
    if (!pickerMarketId || directory.status !== 'ready') return;
    const found = directory.items.find((m) => m.id === pickerMarketId);
    if (!found) return;
    setSelectedMarkets((prev) => {
      if (prev.length >= MAX_COPILOT_MARKETS || prev.some((x) => x.id === found.id)) return prev;
      return [...prev, { id: found.id, name: found.name, stateName: found.state.name }];
    });
    setPickerMarketId('');
  };

  const removeSelectedMarket = (id) => {
    setSelectedMarkets((prev) => prev.filter((m) => m.id !== id));
  };

  const clearChat = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPending(false);
    setMessages([]);
    setErrorMsg('');
    setLastFailed(null);
  };

  /**
   * @param {string} rawText
   * @param {string | null} [retryId] Id of a question that failed and is being re-sent in place.
   */
  const submitQuestion = async (rawText, retryId = null) => {
    const q = rawText.trim();
    if (!q || pending) return;
    if (q.length > MAX_COPILOT_QUESTION_LENGTH) {
      setErrorMsg(`Please keep questions within ${MAX_COPILOT_QUESTION_LENGTH} characters.`);
      return;
    }

    setErrorMsg('');
    setLastFailed(null);
    setPending(true);
    // Only completed earlier exchanges are sent; this question and failed ones never are.
    const history = buildCopilotHistory(messages);
    const userMsgId = retryId ?? `u-${++msgSeq.current}`;
    if (retryId) {
      setMessages((prev) => prev.map((m) => (m.id === retryId ? { ...m, failed: false } : m)));
    } else {
      setMessages((prev) => [
        ...prev.filter((m) => !m.failed),
        { id: userMsgId, role: 'user', text: q },
      ]);
      setDraft('');
    }

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await askCopilot(
        client,
        {
          question: q,
          commodity_id: commodityId || null,
          state_id: stateId || null,
          market_ids: selectedMarkets.map((m) => m.id),
          language,
          history,
        },
        controller.signal,
      );
      if (abortRef.current !== controller) return; // cleared or left while waiting
      const botMsgId = `a-${++msgSeq.current}`;
      setMessages((prev) => [...prev, { id: botMsgId, role: 'assistant', data: result }]);
    } catch (err) {
      if (abortRef.current !== controller) return;
      setMessages((prev) => prev.map((m) => (m.id === userMsgId ? { ...m, failed: true } : m)));
      setLastFailed({ id: userMsgId, text: q });
      setErrorMsg(describeCopilotError(err));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setPending(false);
      }
    }
  };

  const lastAnswer = [...messages].reverse().find((m) => m.role === 'assistant');
  const lastIntent =
    pending || !lastAnswer || messages.at(-1)?.role !== 'assistant' ? null : lastAnswer.data.intent;
  const prompts = suggestedPrompts(language, lastIntent);
  const lastProviderKind = lastAnswer?.data.provider_kind ?? null;
  const showLanguageNote =
    (language === 'hi' || language === 'mr') &&
    lastProviderKind !== null &&
    lastProviderKind !== 'groq';

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-space-sm">
      <header className="flex flex-wrap items-center justify-between gap-space-sm rounded-2xl bg-surface-container-lowest p-space-sm shadow-sm">
        <div className="flex min-w-0 items-center gap-space-sm">
          <span
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary-container text-on-primary"
            aria-hidden="true"
          >
            <MaterialIcon name="smart_toy" />
          </span>
          <div className="min-w-0">
            <h1
              id="page-title"
              className="font-headline-sm text-headline-sm font-extrabold text-primary"
            >
              AI Copilot
            </h1>
            <p className="font-label-xs text-label-xs text-on-surface-variant">
              Market assistant grounded in verified FASALYTICS records. Every price, date and
              forecast shown comes from the database, not from the AI&apos;s own words.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-space-xs">
          {messages.length > 0 ? (
            <button
              type="button"
              onClick={clearChat}
              className="min-h-[36px] rounded-full bg-surface-container-high px-3 font-label-xs text-label-xs font-semibold text-on-surface"
            >
              Clear chat
            </button>
          ) : null}
          <button
            type="button"
            disabled
            aria-label="Voice input (not available)"
            title="Voice input is not available yet"
            className="flex h-10 w-10 cursor-not-allowed items-center justify-center rounded-full bg-surface-container-high text-outline"
          >
            <MaterialIcon name="mic_off" />
          </button>
        </div>
      </header>

      <InfoBanner icon="verified_user">
        No phone number, Firebase token, or UID is ever sent with questions. Your question and your
        last few messages from this tab (never saved) are used to answer follow-ups; when AI mode is
        on they are sent to Groq Cloud with phone numbers and emails masked. Responses cite only
        verified historical reports and validated AI forecasts —{' '}
        <strong>never guaranteed profits or invented costs</strong>.
      </InfoBanner>

      <div
        role="group"
        aria-label="Reply language"
        className="flex flex-wrap items-center gap-space-xs rounded-2xl bg-surface-container-lowest p-space-sm shadow-sm"
      >
        <span className="font-label-sm text-label-sm font-bold text-on-surface">
          Reply language
        </span>
        {COPILOT_LANGUAGES.map((opt) => (
          <button
            key={opt.value}
            type="button"
            aria-pressed={language === opt.value}
            onClick={() => setLanguage(/** @type {any} */ (opt.value))}
            className={`min-h-[40px] rounded-full px-4 font-label-sm text-label-sm font-semibold ${
              language === opt.value
                ? 'bg-primary text-on-primary'
                : 'bg-surface-container-high text-on-surface hover:bg-primary/10'
            }`}
          >
            {opt.label}
          </button>
        ))}
        {showLanguageNote ? (
          <p className="basis-full font-label-xs text-label-xs text-on-surface-variant">
            The last answer came from the rule-based engine (template Hindi/Marathi support only).
            For natural conversation, Groq AI mode is needed.
          </p>
        ) : null}
      </div>

      {/* Optional crop / state / mandi context */}
      <section
        aria-label="Market context"
        className="flex flex-col gap-space-xs rounded-2xl bg-surface-container-lowest p-space-sm shadow-sm"
      >
        <div className="grid grid-cols-1 gap-space-xs sm:grid-cols-3">
          <RegistrySelect
            label="Commodity"
            placeholder={catalogue.status === 'ready' ? 'Select commodity' : 'Loading…'}
            unavailable={catalogue.status !== 'ready'}
            unavailableNote="Loading commodity catalogue…"
            options={commodityOptions}
            value={commodityId}
            onChange={(val) => setCommodityEdit(val)}
          />
          <RegistrySelect
            label="State filter"
            placeholder={states.status === 'ready' ? 'All states' : 'Loading…'}
            unavailable={states.status !== 'ready'}
            unavailableNote="Loading states…"
            options={stateOptions}
            value={stateId}
            onChange={(val) => {
              setStateEdit(val);
              setPickerMarketId('');
            }}
          />
          <SearchField
            label="Find a mandi"
            value={marketSearch}
            onChange={setMarketSearch}
            placeholder="Search mandi…"
          />
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex-1">
            <RegistrySelect
              label="Context mandi (optional, up to 5)"
              placeholder={
                directory.status === 'loading'
                  ? 'Loading mandis…'
                  : marketOptions.length > 0
                    ? 'Select a mandi to add'
                    : 'No matching mandis'
              }
              unavailable={directory.status !== 'ready' || marketOptions.length === 0}
              unavailableNote="Adjust filters to find a mandi."
              options={marketOptions}
              value={pickerMarketId}
              onChange={setPickerMarketId}
            />
          </div>
          <button
            type="button"
            disabled={
              !pickerMarketId ||
              selectedMarkets.length >= MAX_COPILOT_MARKETS ||
              selectedMarkets.some((m) => m.id === pickerMarketId)
            }
            onClick={addSelectedMarket}
            className="min-h-[44px] shrink-0 rounded-xl bg-primary px-4 font-label-sm text-label-sm font-bold text-on-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            Add mandi
          </button>
        </div>

        {selectedMarkets.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {selectedMarkets.map((m) => (
              <span
                key={m.id}
                className="inline-flex items-center gap-1 rounded-full bg-surface-container-high pl-3 pr-1 font-label-xs text-label-xs font-semibold text-on-surface"
              >
                <span>{m.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${m.name}`}
                  onClick={() => removeSelectedMarket(m.id)}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-on-surface-variant hover:bg-error-container/50"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}
      </section>

      {/* Conversation log */}
      <section
        aria-label="Conversation"
        role="log"
        aria-live="polite"
        className="flex min-h-[280px] flex-col gap-space-sm rounded-2xl bg-surface-container-low p-space-sm sm:p-space-md"
      >
        {messages.length === 0 && !pending && !errorMsg ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
            <MaterialIcon name="smart_toy" className="text-[36px] text-primary" />
            <h2 className="font-headline-sm text-headline-sm font-bold text-on-surface">
              Ask any crop, storage, market, or forecast question
            </h2>
            <p className="max-w-md font-body-sm text-body-sm text-on-surface-variant">
              Type your own question in English, Hindi, or Marathi (up to{' '}
              {MAX_COPILOT_QUESTION_LENGTH} characters) and ask follow-ups naturally. Suggested
              prompts below are optional. For mandi comparisons or forecasts, add 1–5 mandis above.
            </p>
          </div>
        ) : null}

        {messages.map((msg) =>
          msg.role === 'user' ? (
            <article
              key={msg.id}
              className="ml-auto max-w-[85%] rounded-2xl rounded-br-sm bg-primary px-4 py-2.5 font-body-md text-body-md text-on-primary shadow-sm"
            >
              {msg.text}
              {msg.failed ? (
                <span className="mt-1 block font-label-xs text-label-xs opacity-80">
                  Not sent — use Retry below.
                </span>
              ) : null}
            </article>
          ) : (
            <article
              key={msg.id}
              className="flex max-w-full flex-col gap-2.5 rounded-2xl rounded-bl-sm bg-surface-container-lowest p-4 shadow-sm"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  title={providerStatus(msg.data).title}
                  className={`rounded-full px-2 py-0.5 font-label-xs text-label-xs font-bold uppercase tracking-wide ${providerStatus(msg.data).tone}`}
                >
                  {providerStatus(msg.data).text}
                </span>
                <span className="rounded-full bg-tertiary-fixed/50 px-2 py-0.5 font-label-xs text-label-xs font-semibold text-on-tertiary-fixed-variant">
                  {msg.data.intent}
                </span>
              </div>
              {msg.data.provider_kind === 'fallback' &&
              msg.data.fallback_reason === 'rate_limited' ? (
                <p
                  role="note"
                  className="rounded-lg bg-secondary-container/50 px-3 py-1.5 font-label-xs text-label-xs text-on-secondary-container"
                >
                  AI chat hit its brief per-minute limit. Please wait about 30–60 seconds before
                  sending another free-form question — below is a verified rule-based reply (not an
                  AI-generated answer).
                </p>
              ) : null}
              <RichAnswer text={msg.data.answer} idPrefix={msg.id} />

              {msg.data.facts.length > 0 ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {msg.data.facts.map((f, idx) => (
                    <div
                      key={`${msg.id}-f-${idx}`}
                      className={`rounded-xl p-3 ${
                        f.kind === 'ai_forecast'
                          ? 'bg-tertiary-fixed/25'
                          : 'bg-surface-container-low'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-label-sm text-label-sm font-bold text-on-surface">
                          {f.label}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 font-label-xs text-label-xs font-bold uppercase ${
                            f.kind === 'ai_forecast'
                              ? 'bg-tertiary-fixed text-on-tertiary-fixed-variant'
                              : 'bg-primary/15 text-primary'
                          }`}
                        >
                          {f.kind === 'ai_forecast' ? 'AI estimate' : 'Observed'}
                        </span>
                      </div>
                      <p className="mt-1 font-headline-sm text-headline-sm font-extrabold tabular-nums text-on-surface">
                        {f.value}
                      </p>
                      <p className="font-label-xs text-label-xs text-on-surface-variant">
                        {f.sublabel}
                      </p>
                      <p className="mt-0.5 font-label-xs text-label-xs text-on-surface-variant">
                        {f.meta}
                      </p>
                    </div>
                  ))}
                </div>
              ) : null}

              {msg.data.bullets.length > 0 ? (
                <ul className="list-disc space-y-1 pl-5 font-body-sm text-body-sm text-on-surface-variant">
                  {msg.data.bullets.map((b, i) => (
                    <li key={`${msg.id}-b-${i}`}>{b}</li>
                  ))}
                </ul>
              ) : null}

              {msg.data.suggested_links.length > 0 ? (
                <div className="flex flex-wrap gap-2 pt-1">
                  {msg.data.suggested_links.map((lnk) => (
                    <Link
                      key={`${msg.id}-${lnk.to}`}
                      to={lnk.to}
                      className="inline-flex min-h-[36px] items-center rounded-lg bg-surface-container-high px-3 font-label-xs text-label-xs font-bold text-primary hover:bg-primary/10"
                    >
                      {lnk.label} →
                    </Link>
                  ))}
                </div>
              ) : null}

              {msg.data.data_sources.length > 0 ? (
                <p className="font-label-xs text-label-xs text-on-surface-variant">
                  Sources:{' '}
                  {msg.data.data_sources
                    .map(
                      (s) =>
                        `${s.label} (${s.endpoint}${s.latest_date ? `, latest ${s.latest_date}` : ''}${s.cutoff_date ? `, cutoff ${s.cutoff_date}` : ''})`,
                    )
                    .join(' · ')}
                </p>
              ) : null}

              <ul className="border-t border-outline-variant/40 pt-2 font-label-xs text-label-xs text-outline">
                {msg.data.disclosures.map((d, i) => (
                  <li key={`${msg.id}-d-${i}`}>{d}</li>
                ))}
              </ul>
            </article>
          ),
        )}

        {pending ? (
          <div aria-busy="true" aria-label="Preparing grounded answer" role="status">
            <SkeletonCard lines={3} />
          </div>
        ) : null}

        {errorMsg ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-error-container/40 px-4 py-3 font-label-sm text-label-sm text-on-error-container"
          >
            <span>{errorMsg}</span>
            {lastFailed ? (
              <button
                type="button"
                onClick={() => submitQuestion(lastFailed.text, lastFailed.id)}
                className="min-h-[36px] shrink-0 rounded-lg bg-surface-container-lowest px-3 font-label-xs text-label-xs font-bold text-on-surface shadow-sm"
              >
                Retry
              </button>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Starter prompt chips */}
      <div
        className="flex gap-space-xs overflow-x-auto pb-1"
        role="group"
        aria-label={lastIntent ? 'Suggested follow-up questions' : 'Suggested questions'}
      >
        {prompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => setDraft(prompt)}
            className="min-h-[38px] shrink-0 rounded-full bg-surface-container-high px-4 py-2 font-label-xs text-label-xs font-semibold text-on-surface hover:bg-primary/10"
          >
            {prompt}
          </button>
        ))}
      </div>

      {/* Input form */}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submitQuestion(draft);
        }}
        className="flex items-center gap-space-xs rounded-full bg-surface-container-lowest p-1.5 shadow-md"
      >
        <label htmlFor="copilot-input" className="sr-only">
          Ask the AI Copilot
        </label>
        <input
          id="copilot-input"
          type="text"
          maxLength={MAX_COPILOT_QUESTION_LENGTH}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Ask any farming, storage, mandi price, or forecast question…"
          autoComplete="off"
          className="min-h-[44px] flex-1 bg-transparent px-3 font-body-md text-body-md outline-none placeholder:text-outline"
        />
        <span className="hidden shrink-0 pr-1 font-label-xs text-label-xs tabular-nums text-outline sm:inline">
          {draft.length}/{MAX_COPILOT_QUESTION_LENGTH}
        </span>
        <button
          type="submit"
          disabled={pending || !draft.trim()}
          aria-label="Send question"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-on-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          <MaterialIcon name="send" />
        </button>
      </form>
    </div>
  );
}
