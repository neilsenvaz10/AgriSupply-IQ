import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MaterialIcon } from '../components/ui/MaterialIcon';
import { RegistrySelect, SearchField } from '../components/ui/controls';
import { InfoBanner, PreviewBadge, SkeletonCard } from '../components/ui/primitives';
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
  MAX_COPILOT_MARKETS,
  MAX_COPILOT_QUESTION_LENGTH,
  askCopilot,
} from '../services/agri/copilot';

const PROMPTS = [
  'Compare prices between the selected mandis',
  'Which mandis are forecast-ready for Potato?',
  'Explain the AI forecast for the selected mandi',
  'How fresh is the latest report date?',
  'Difference between observed price vs AI estimate',
  'Should I sell now or wait?',
  'What if diesel prices rise?',
];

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
 * AI Copilot — Stage 1 deterministic, data-grounded MVP (no external paid LLM).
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
  const [pending, setPending] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [lastFailedQuestion, setLastFailedQuestion] = useState('');
  const msgSeq = useRef(0);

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

  const submitQuestion = async (rawText) => {
    const q = rawText.trim();
    if (!q || pending) return;
    if (q.length > MAX_COPILOT_QUESTION_LENGTH) {
      setErrorMsg(`Please keep questions within ${MAX_COPILOT_QUESTION_LENGTH} characters.`);
      return;
    }

    setErrorMsg('');
    setLastFailedQuestion('');
    setPending(true);
    const userMsgId = `u-${++msgSeq.current}`;
    setMessages((prev) => [...prev, { id: userMsgId, role: 'user', text: q }]);
    setDraft('');

    try {
      const result = await askCopilot(client, {
        question: q,
        commodity_id: commodityId || null,
        state_id: stateId || null,
        market_ids: selectedMarkets.map((m) => m.id),
      });
      const botMsgId = `a-${++msgSeq.current}`;
      setMessages((prev) => [...prev, { id: botMsgId, role: 'assistant', data: result }]);
    } catch (err) {
      setLastFailedQuestion(q);
      setErrorMsg(describeCopilotError(err));
    } finally {
      setPending(false);
    }
  };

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
              Deterministic market assistant grounded in FASALYTICS records (no external paid LLM).
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-space-xs">
          <PreviewBadge>Preview — Stage 1 grounded</PreviewBadge>
          {messages.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                setErrorMsg('');
                setLastFailedQuestion('');
              }}
              className="min-h-[36px] rounded-full bg-surface-container-high px-3 font-label-xs text-label-xs font-semibold text-on-surface"
            >
              Clear chat
            </button>
          ) : null}
          <button
            type="button"
            disabled
            aria-label="Voice input (not available)"
            title="Voice input is not available in Stage 1"
            className="flex h-10 w-10 cursor-not-allowed items-center justify-center rounded-full bg-surface-container-high text-outline"
          >
            <MaterialIcon name="mic_off" />
          </button>
        </div>
      </header>

      <InfoBanner icon="verified_user">
        No personal phone number, Firebase token, or UID is sent with questions. Responses cite only
        verified historical reports and validated AI forecasts —{' '}
        <strong>never guaranteed profits or invented costs</strong>.
      </InfoBanner>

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
              Ask about verified mandi prices and AI forecasts
            </h2>
            <p className="max-w-md font-body-sm text-body-sm text-on-surface-variant">
              Pick a suggested question below or type your own (up to {MAX_COPILOT_QUESTION_LENGTH}{' '}
              characters). For mandi comparisons or forecasts, add 1–5 mandis above.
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
            </article>
          ) : (
            <article
              key={msg.id}
              className="flex max-w-full flex-col gap-2.5 rounded-2xl rounded-bl-sm bg-surface-container-lowest p-4 shadow-sm"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-primary/10 px-2 py-0.5 font-label-xs text-label-xs font-bold uppercase tracking-wide text-primary">
                  Grounded · No external LLM
                </span>
                <span className="rounded-full bg-tertiary-fixed/50 px-2 py-0.5 font-label-xs text-label-xs font-semibold text-on-tertiary-fixed-variant">
                  {msg.data.intent}
                </span>
              </div>
              <p className="font-body-md text-body-md font-medium text-on-surface">
                {msg.data.answer}
              </p>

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
          <div aria-busy="true" aria-label="Preparing grounded answer">
            <SkeletonCard lines={3} />
          </div>
        ) : null}

        {errorMsg ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-error-container/40 px-4 py-3 font-label-sm text-label-sm text-on-error-container"
          >
            <span>{errorMsg}</span>
            {lastFailedQuestion ? (
              <button
                type="button"
                onClick={() => submitQuestion(lastFailedQuestion)}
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
        aria-label="Suggested questions"
      >
        {PROMPTS.map((prompt) => (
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
          placeholder="Ask about mandi comparison, forecasts, or report dates…"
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
