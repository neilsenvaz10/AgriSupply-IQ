# Milestone 16 — Phase 2A: Groq Cloud backend integration

Status: backend complete, mocked-test verified. **Not run against the real Groq API** (no key was
used; CI makes no paid calls). Default remains `COPILOT_PROVIDER=deterministic`.

## How it works

`POST /api/v1/copilot/ask` (unchanged URL, rate limiter and 8 KB body limit):

1. Parse and validate the body (`question`, optional `commodity_id`, `state_id`, `market_ids`,
   `language` = auto/en/hi/mr, `history` up to 6 turns). Unknown fields and `system` roles are 400.
2. Reject prompt injection in the question **and every history turn** (the client can forge
   `assistant` turns). Refusal happens before Groq or PostgreSQL are touched.
3. `COPILOT_PROVIDER=deterministic` (default): the Stage 1 engine answers, exactly as before.
4. `COPILOT_PROVIDER=groq`: bounded tool loop (below). On any failure the **same request** is
   answered by the deterministic engine with truthful metadata.

## Files

| File | Role |
|---|---|
| `apps/api/src/copilot/groqClient.js` | Groq HTTP client, daily token budget, bounded tool loop |
| `apps/api/src/copilot/tools.js` | Five read-only allow-listed tools |
| `apps/api/src/copilot/grounding.js` | Numeric grounding guard (new in this pass) |
| `apps/api/src/copilot/engine.js` | Body validation (language/history), redaction, response envelope |
| `apps/api/src/routes/copilot.routes.js` | Provider switch, fallback |
| `apps/api/src/config/env.js` | Validated `COPILOT_PROVIDER` / `GROQ_*` settings |
| `compose.yaml`, `compose.prod.yaml` | Env passthrough (empty key, deterministic default) |
| `docs/api/express.openapi.json` | Response fields and fallback reason codes |

No database migration, schema change or data write. No web (React) change.

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `COPILOT_PROVIDER` | `deterministic` | `deterministic` or `groq` |
| `GROQ_API_KEY` | empty | Server-side only; never logged or returned. Startup logs only "key configured: yes/no" |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | `openai/gpt-oss-20b` also supported |
| `GROQ_TIMEOUT_MS` | 8000 | Per HTTP call. Whole turn is capped at `min(2 x this, 12 s)` |
| `GROQ_MAX_COMPLETION_TOKENS` | 500 | Sent as `max_completion_tokens` |
| `GROQ_MAX_TOOL_ROUNDS` | 2 | The final round is always tool-free |
| `GROQ_REASONING_EFFORT` | `low` | low / medium / high |
| `GROQ_DAILY_TOKEN_BUDGET` | 150000 | Process-local, see below |

## Tools (strict, read-only)

`resolve_entities`, `get_mandi_summary`, `compare_mandis`, `list_eligible_forecast_markets`,
`get_mandi_forecast`. Each validates UUIDs, array bounds and allowed argument keys; unknown tools
and extra arguments throw and the model only sees `tool_rejected_or_failed`. They use the existing
read-only pool and repositories and the existing intelligence-service client. No SQL text from the
model, no writes, no URLs. At most 5 tool calls per round; results over 6,000 characters are
replaced by an error. The forecast tool returns only cutoff date, model name and the +1/+3/+7 day
points with the 80% band.

## Grounding

- Cards (`facts`, `data_sources`, disclosures, links) are built by the server from tool results.
- **Numeric guard:** every number in the model's text must appear in the tool results, fact cards,
  data sources, or the farmer's own question/user turns (Devanagari digits, Indian/Western
  grouping and ordinary rounding are handled; forged assistant turns are not evidence). Small
  structural numbers (0-10, 20, 31, 60, 80, 365) are allowed. Anything else (an invented price, a
  per-kg conversion, an extrapolation) rejects the answer with `ungrounded_answer` and the
  deterministic engine answers instead.
- The prompt forbids invented prices, freight, guarantees and sell/wait advice, and requires
  separating observed history from AI forecasts with cutoff date and 80% band. The prompt is a
  request; the numeric guard and server cards are the enforcement.
- Responses always carry `is_live: false` and `not_guaranteed: true`.

## Privacy

- Sent to Groq: system prompt, redacted question, redacted history, tool results. Never sent:
  Firebase token, UID, phone number, headers. The route does not read `Authorization`.
- Redaction: Indian phone numbers, emails, Bearer tokens, JWTs.
- Reasoning text is not requested (`include_reasoning: false`).
- Logs on fallback contain only a reason code and request id.

## Fallback reasons (`fallback_reason`)

`missing_key`, `budget_exceeded`, `rate_limited` (429), `auth_error` (401/403),
`provider_error` (5xx/network), `timeout`, `invalid_response`, `truncated_response`
(`finish_reason=length`), `ungrounded_answer`, `max_tool_rounds`. The fallback response has
`provider: "deterministic"`, `model: null`, `external_llm_used: false`, `fallback_used: true`.

## Cost control

Per-call output cap, bounded rounds, per-IP copilot rate limit (existing), and a daily token
budget. **The budget is process-local**: it lives in memory, resets at UTC midnight or when the
API restarts, and is not shared between replicas, so N replicas can spend up to N x the budget.
A shared store would be needed for a hard global cap (no migration was added).

## Defects found and fixed in the pre-existing working-tree draft

1. **Wrong Groq parameter:** the draft sent `reasoning_format: 'parsed'`. Groq documents it as
   unsupported for `gpt-oss` models and exclusive with `include_reasoning`
   ([Groq reasoning docs](https://console.groq.com/docs/reasoning)); it would likely have returned
   400 on every call. Now gpt-oss gets `reasoning_effort` + `include_reasoning: false`; other
   models get neither. *Verified only by reading docs; not by a live call.*
2. Model-written numbers were not checked -> numeric guard added.
3. Injection check ignored forged `assistant` history turns -> now checks all turns.
4. Assistant message kept all tool calls but only answered the first 5 (provider would reject)
   -> only kept calls are echoed.
5. Truncated completions (reasoning consumed the cap) could be shown -> rejected.
6. No overall deadline (3 x 8 s could exceed the 15 s request timeout) -> turn deadline.
7. Budget was checked once with a tiny prompt allowance -> checked per round, 1,500-token allowance.
8. Forecast tool returned the whole forecast object -> compact view.
9. Prompt had no off-topic rule -> added.
10. Docker had no passthrough, so Groq mode could not be enabled there -> added (empty default).

## Tests (all Groq calls mocked)

API suite: **536 passed, 38 skipped** (skips need a database/integration environment), 27 files
passed, 6 skipped. `eslint`, `tsc` (`npm run check`) and `prettier --check` clean.
Copilot coverage includes: single/parallel/multi-round tool calls, tool-free final round, tool cap,
invalid/disallowed tool and oversized result, 429, 401, 5xx, timeout, turn deadline, invalid JSON,
empty choices, truncation, mid-turn budget exhaustion, injection (question, user history, forged
assistant history), system role and unknown field rejection, PII redaction, API key never in
body/result, ungrounded number fallback, Devanagari/rounding grounding, and an end-to-end
`compare_mandis` run with real tool code over a fake read-only pool.

## Not done / needs the owner

- **The web app cannot display Groq answers yet.** `apps/web/src/services/agri/copilot.js` throws
  when `external_llm_used !== false`. Phase 2B must update it (and add the language/history
  fields, a provider label, and fallback messaging) **before** `COPILOT_PROVIDER=groq` is used by
  real users. Until then, leave the default.
- A real Groq call (key, model access, tool-call behaviour of `gpt-oss`, latency) is unverified.
- Hindi/Marathi answer quality is untested; only grounding of Devanagari digits is.
- `docs/geography/DEV_MIGRATION_CHECKLIST.md` shows as modified (line endings only) and
  predates this phase; untouched here.
- Nothing was committed, pushed, deployed or rebuilt. No containers were rebuilt, so running
  containers do not contain this code.

## Addendum (Phase 2C, live verification)

The first live calls (see `MILESTONE_16_PHASE_2B_2C_REPORT.md`) found problems the mocked tests
could not: tool schemas with `minimum`/`maxItems` made Groq reject the model's call with
`400 tool_use_failed`; the model priced a verified number "per kg"; "latest price" for a single
mandi had no tool and the window median was described as "today's price"; the model needed the
server date to state a report's age. Consequences for this document: there are now **six** tools
(`get_latest_mandi_price` added), tool schemas carry no numeric constraints (the server enforces
them), a unit guard rejects non-quintal pricing, and the extra fallback reasons `invalid_request`
and `tool_call_invalid` exist. The statement that Groq mode could not be shown in the web app is
resolved by Phase 2B.
