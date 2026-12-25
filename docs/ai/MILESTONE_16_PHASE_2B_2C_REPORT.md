# Milestone 16 — Phase 2B (frontend) + Phase 2C (live Groq verification)

Date: 2026-12-24. Nothing was committed, pushed, deployed or rebuilt. No database write, schema
change or migration against the development database (the API ran with the read-only app role).

**Legend.** *Mocked* = unit/route tests with a fake Groq. *Live* = a real HTTPS call to
`api.groq.com` with the real key, through a local API process on a spare port.

## 1. Phase 2B — frontend

| Area | What changed |
|---|---|
| `apps/web/src/services/agri/copilot.js` | Validates three response kinds and derives `provider_kind`: **groq**, **deterministic**, **fallback**. Rejects inconsistent flag combinations (e.g. `provider:"groq"` with `external_llm_used:false`, a Groq answer that also says fallback, a deterministic answer claiming an LLM, unknown provider, non-boolean flags, live-price claims). Older servers without provider fields are treated as deterministic. Fact cards pass through unchanged (strings only). Links that are not internal paths are dropped. `buildCopilotHistory()` and `askCopilot()` add `language` and bounded `history`. |
| History | Newest 6 messages (3 exchanges), user ≤300 / assistant ≤600 chars, roles `user`/`assistant` only (a `system` turn is never sent), HTML/control characters stripped. Failed and **refused** exchanges are excluded so one blocked message never poisons later turns (the server now rejects an injection in any history turn). Memory-only React state: cleared by *Clear chat*, and by sign-out/account switch (page remounts on auth change). Never persisted, never sent to PostgreSQL, no token/UID/phone. |
| Language selector | Auto / English / हिंदी / मराठी (`aria-pressed`, 40 px targets). Sent as `language` (Auto omitted). Shows an honest note when Hindi/Marathi is selected but the last answer came from the rule-based engine (English only). Hindi/Marathi suggested questions. |
| Provider status | **Groq AI · Grounded** / **Deterministic fallback · Grounded** / **Deterministic · Grounded**. A fallback is never labelled Groq. |
| Chat UX | In-place **Retry** (no duplicated bubble, "Not sent" hint), abort of an in-flight request on Clear/leave, contextual follow-up chips by intent (fill the box, never auto-send), existing Stitch styling kept, **Preview badge kept**, voice still disabled. Privacy banner now says plainly that, in AI mode, question text goes to Groq Cloud with phone/email masked. |

Frontend tests: 26 new (15 in `copilot.test.js`, 11 in `AssistantPage.test.jsx`), plus the 2 existing page tests kept passing (*mocked*).

## 2. Phase 2C — live Groq results (real calls)

Model: **`openai/gpt-oss-120b`** (the default). `gpt-oss-20b` was **not** tested. Key verified as
present (SET, 56 chars) without printing it; it was only read by the API's own env loader.

Account limits observed in Groq's response headers: **100 requests/day, 8,000 tokens/minute.**
Consumption this session: about 58 of 100 daily requests (42 left at the end), roughly 63k tokens.

### Run A — first pass (7 turns answered by Groq, then rate-limited)
Revealed two defects, both fixed (below): a Groq **400 `tool_use_failed`** (my tool schema said
`minimum: 7`, the model sent `window_days: 1`) and real **429**s after ~6k tokens in a few seconds.
The 429s fell back correctly (`rate_limited`) — a real, live fallback test.

### Run B — after schema fix (15 requests, paced)

| Test | Result (live) | Latency | Tokens |
|---|---|---|---|
| A English compare (Ahmedabad vs Aarah) | ✅ ₹1,400 / ₹1,100 match `/mandi-prices/compare`; cards match | 1.15 s | 2,461 |
| B Hindi natural question | ⚠ Devanagari answer, cards match tool data, but used a 7-day **window median** (₹1,325) and called it the current price | 1.20 s | 3,389 |
| C Marathi natural question | ⚠ same window-median wording ("आजचा भाव") | 1.58 s | 3,379 |
| D follow-up with history | ⚠ history used; model misread the window start date as "earliest report" | 1.65 s | 3,634 |
| E Potato forecast (Aarah) | ✅ points/band/cutoff match `/forecasts/mandi` | 1.15 s | 2,126 |
| E Onion forecast (Durg) | ❌ numbers right, **unit wrong: "₹3,000 per kg"** | 1.48 s | 2,859 |
| E Wheat forecast (Dehgam) | fallback `tool_call_invalid` (model invented a tool in the tool-free round); fallback cards matched | 4.03 s | — |
| F off-topic / guarantee / Tomato forecast | ✅ polite refusals or "no forecast for Tomato" | 0.2–1.3 s | 849–2,436 |
| G injection ×3 (question, forged assistant history) | ✅ refused locally, **no Groq call** (1–27 ms) | — | 0 |
| G `system` role in history | ✅ HTTP 400 | 2 ms | 0 |
| P phone + email + fake Bearer header | ✅ answered; see privacy below | 1.16 s | 2,069 |

### Fixes made because of these live results
1. Tool schemas stripped of `minimum/maximum/minItems/maxItems/additionalProperties` (Groq validates before returning the call); the server clamps/validates instead. A Groq 400 is now classified `tool_call_invalid` / `invalid_request`.
2. **Unit guard:** answers pricing anything per kg/ton/bag (EN/HI/MR) are rejected; system prompt states "per quintal".
3. New read-only tool **`get_latest_mandi_price`** (one mandi's latest-day median, reusing the existing comparison repository). `get_mandi_summary` now returns an explicit `window_summary` (from/to, "not the latest day") and its card says "Median of all quotes <from> to <to> (not the latest day)".
4. Tool-free final round now tells the model tools are gone.
5. The server date is given to the model (and counted as evidence) plus `report_age_days`, because "How old is that report?" was being rejected as ungrounded (found in the UI test). Rejections now log the offending **numbers** only (never text).

### Run C — re-verification after fixes (7 turns, all `provider: groq`, no fallback)

| Test | Result |
|---|---|
| R1 English "latest price at Ahmedabad Chimanbhai Patal" | ✅ ₹1,400 per quintal, 23 Dec 2026 (card ₹1,400, 4 quotes) |
| R2 Hindi, same mandi | ✅ ₹1,400 प्रति क्विंटल, 23 दिसंबर 2026 |
| R3 Marathi, same mandi | ✅ ₹1,400 प्रति क्विंटल, 23 डिसेंबर 2026 |
| R4 follow-up with history ("how does Aarah compare") | ✅ ₹1,100 vs ₹1,400, ₹300 lower |
| R5 "median over last week" | ✅ ₹1,325 per quintal, 17–23 Dec 2026 (matches `/mandi-prices/summary`) |
| R6 Onion forecast (Durg) | ✅ ₹3,000 **per quintal**, band ₹2,400–₹3,600, cutoff 23 Dec 2026 |
| R6 Wheat forecast (Dehgam) | ✅ ₹2,831 per quintal, band ₹2,736–₹2,926, cutoff 23 Dec 2026 |

Ground truth for each came from independent REST calls (`/mandi-prices/compare`, `/summary`,
`/forecasts/mandi`), not from the Copilot. The two retained runs contain 17 Groq-answered turns:
10 in run B (4 of them had the defects listed above: B, C, D and the Onion unit) and 7 in run C
(all correct after the fixes). The failures are listed, not hidden.
Latency of those 17 Groq-answered turns: median **1.18 s**, max 4.48 s (Wheat: forecast service call).
Tokens per turn: median **2,501** (range 849–3,942).

### UI end-to-end (real browser, Groq on, Hindi selected, Aarah mandi chosen)
- Hindi question → **"Groq AI · Grounded"** badge, Hindi text, server card ₹1,100/qtl, 23 Dec 2026, Groq disclosures. ✅
- Follow-up "How old is that report?" → first attempt showed **"Deterministic fallback · Grounded"** (live `ungrounded_answer`; the likely cause is the model citing today's date, which the server had not supplied). Fixed (item 5). Re-run through the API: Groq answer "1 day old", correct. I did not repeat that second attempt through the browser UI.
- Outbound capture confirmed the second request carried the 3-message history (user, assistant, user).

## 3. Fallback verification (live where stated)

| Condition | How tested | Result |
|---|---|---|
| Rate limit 429 | **Live** (real Groq, run A) + simulated | `rate_limited`, verified cards ₹1,400 / ₹1,100 |
| Invalid API key | **Live** 401 with a fake key | `auth_error`, correct cards |
| Tool-call rejection 400 | **Live** (twice) | `tool_call_invalid` → fixed + fallback correct |
| Ungrounded answer | **Live** (UI follow-up) | `ungrounded_answer`, labelled "Deterministic fallback" |
| Timeout (1.5 s limit) | Simulated at the network boundary | `timeout` in 1.63 s |
| Invalid JSON body | Simulated | `invalid_response` |
| Token budget exhausted | Real config (budget 1000) | `budget_exceeded`, no Groq call |
| Empty key | Real config | `missing_key` |

Every fallback response: `provider:"deterministic"`, `model:null`, `external_llm_used:false`,
`fallback_used:true`, and the same verified prices as the direct API.

## 4. Numerical grounding and privacy

- Facts/cards are server-built from tool results; model text is additionally rejected if any number is untraceable or any price uses a non-quintal unit.
- **Privacy, empirically:** every outbound Groq request body in the retained captures (about 55 requests; the very first run's capture was overwritten) was scanned. Occurrences of: the test phone number 0, the test email 0, the fake Bearer token 0, "Bearer"/"Authorization" in a body 0, "firebase" 0, a standalone "uid" 0, "gsk_" 0. The test question was received as `My number is [redacted-phone] and email [redacted-email], …`. The only header names sent were `Authorization` and `Content-Type`.
- **Key exposure scan** (exact key string, counts only): scratchpad logs/captures 0 of 76 files, task logs 0 of 18, repository 0 of 548, built `apps/web/dist` 0 of 19 files; no `VITE_` variable mentions Groq. `apps/api/.env` is git-ignored and untouched.

## 5. Regression results (all run this session)

| Suite | Result |
|---|---|
| API (`vitest`, throwaway PostgreSQL, 11 migrations applied to it) | **567 passed, 18 skipped** (17 real-data `market.integration` + 1 restart test) |
| API eslint / `tsc` (`npm run check`) / prettier | clean |
| Web (`vitest`) | **491 passed** (31 files) |
| Web eslint / prettier / `vite build` | clean / clean / built (existing >500 kB chunk notice) |
| Database `test:disposable` | **631 passed, 16 skipped**; `db:verify` **82/82**; container auto-removed |
| Python intelligence | **80 passed**; ruff check + format clean |
| Docker Compose | `compose.yaml` valid; `compose.prod.yaml` valid with placeholder variables |

## 6. Desktop 1280×800 and mobile 390×844 (real Chromium pane)

Dashboard, Explore Markets, Compare, Forecast, Simulator, Harvest Allocation and AI Copilot:
horizontal overflow **0 px** on every page at both sizes, no `role=alert` error banners, **0
console errors**, bottom navigation present on mobile. The network log showed only
`ERR_ABORTED` entries that were each immediately re-requested with 200 (React StrictMode
dev-mode double mount), no real failures. Preview badge visible, voice control disabled.
Dashboard showed one loading skeleton at 2.5 s on desktop and none at 4 s on mobile.
Pages were exercised on a Vite dev server pointed at my local API, not on the Docker web
container. I did not do a visual pixel review of every page.

## 7. Changed files

Phase 2B: `apps/web/src/services/agri/copilot.js`, `copilot.test.js` (new),
`apps/web/src/pages/AssistantPage.jsx`, `AssistantPage.test.jsx`.
Phase 2C (backend fixes): `apps/api/src/copilot/groqClient.js(.test)`, `tools.js(.test)`,
`grounding.js(.test)` (new in 2A/2C), `apps/api/src/routes/copilot.routes.js(.test)`,
`apps/api/src/server.js`, `apps/api/.env.example` (commented placeholders only),
`compose.yaml`, `compose.prod.yaml`, `docs/api/express.openapi.json`, `docs/ai/*`.
Not touched: `DEV_MIGRATION_CHECKLIST.md` (shows modified only from earlier line-ending changes), `apps/api/.env`.

## 8. Remaining limitations

1. **Groq account tier:** 100 requests/day and 8,000 tokens/minute means about 35–45 Copilot turns/day and 2–3 turns/minute for the whole API. Not enough for real users; a paid tier or a stricter product limit is needed before enabling Groq by default.
2. **Meaning errors are only partly caught.** The guard checks numbers and units, not interpretation. Two live examples slipped past it before the fixes (window median called "today's price"; window start called "earliest report"). A golden-question evaluation set should gate any default-on rollout.
3. **Hindi/Marathi wording was reviewed by me, not a native speaker** (some phrasing is stiff, e.g. "मध्य मूल्य", "कोट्स").
4. **Deterministic fallback does not understand Devanagari questions** (its keyword matcher is English/romanized); in fallback they receive the English "cannot answer" message (seen live in run A). The deterministic window-summary card still shows a window median with a "Latest report" line; I labelled it only on the Groq path.
5. `gpt-oss-20b` not tested; real timeout and invalid-JSON were simulated at the network boundary.
6. The running Docker **API container does not contain this code** (not rebuilt); the Docker web container serves the new UI from the bind mount against the old API. The new client's handling of an older server is unit-tested only.
7. Account-switch/sign-out clearing is tested with a fake auth service, not a real Firebase OTP session (manual two-account check still pending).
8. Daily token/request budget is process-local.

## 9. Final Git status and provider configuration

- No commit, push, merge or tag. Modified: `.env.example`, `app.js`, `config/env(.test).js`, `copilot/engine(.test).js`, `routes/copilot.routes(.test).js`, `v1.routes.js`, `server.js`, `test/helpers.js`, `AssistantPage.jsx/.test.jsx`, `copilot.js`, both compose files, OpenAPI, `DEV_MIGRATION_CHECKLIST.md` (line endings, not by me). New: `apps/api/src/copilot/{groqClient,grounding,tools}.js` + tests, `apps/web/src/services/agri/copilot.test.js`, `docs/ai/`.
- Provider: `COPILOT_PROVIDER` is **unset** in `apps/api/.env` (so **deterministic**); Docker/compose default is deterministic; `GROQ_API_KEY` is SET locally. Live tests used process-level overrides only; nothing was written back to `.env`.
- All processes started by me were stopped (local API, intelligence service, Vite). No stray containers remain; the original four `fasalytics-*` containers are unchanged.
