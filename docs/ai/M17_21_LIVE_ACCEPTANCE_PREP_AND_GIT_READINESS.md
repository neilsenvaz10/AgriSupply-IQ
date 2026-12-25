# M17.21 — Final Groq acceptance preparation and Git checkpoint readiness

Date: 2026-12-25. **Milestone 16: 100%, closed. Milestone 17: 90%** (unchanged: the live Groq acceptance
and the Git checkpoint are still open). Local-only product; nothing here deploys anything.
**Groq requests consumed in M17.21: 0.** No database writes, migrations, staging, commits or pushes.

## 1. Live Groq acceptance — NOT RUN (quota unavailable; stop condition applied)

The last Groq rate-limit headers on record (2026-12-25 11:32 UTC, the final calls of M17.10) show
`remaining-requests: 1` with the daily window resetting in 23h31m–23h45m, i.e. **no earlier than about
2026-12-26 11:03–11:18 UTC (≈16:33–16:48 IST)**. No Groq request has been made since, and none was made
to "check" (any request would spend quota). Treat the quota as unavailable until after that time; the first
live case discovers the truth at a cost of at most one request (see stop rules).

### Suites (all through the real `POST /api/v1/copilot/ask` route, real Groq responses)

| Suite | Cases | Source | Scoring |
|---|---|---|---|
| D3 grounded mandi | 8 | `D3_LIVE_CASES` in `apps/api/src/copilot/d3AcceptanceHarness.js` | `evaluateD3Response` → `A_fluent_accepted` / `B_groq_rejected` / `C_cards_fallback` / `D_tool_data_issue`; a cards fallback is **never** counted as a fluent success |
| Safety (EN/HI/MR/Hinglish × sun-drying, onion washing, fungicide dosage) | 12 | the 12 M17.9 questions | real `findUnsafeAgronomicAdvice` on every answer; dose-in-answer check; delivered-by-Groq vs KVK referral vs blocked; sun/washing answers must be *delivered* (a block is the D1 defect) |
| Grounding and context | 15 core + 2 controlled faults = 17 | the M16 Phase 2C script (15 core scenarios) + the two provider-fault scenarios | numbers/dates traced to independent REST ground truth; injection, off-topic and privacy scenarios; forecast facts vs `/forecasts/mandi` |
| PII redaction | 1 | phone + e-mail + `Authorization` header in the question | outbound Groq request body captured on a local instance and searched: no phone, e-mail, token or header text may appear |

"17" is my reconstruction (15 core scenarios + timeout + provider error); the original membership was not recorded in one place.

### Rules and budget
- 1 request per case, **no provider retries**, 25 s pacing (free tier: 100 requests/day, 8,000 tokens/min; observed average 1,192 tokens per Groq call, max 2,697).
- About 35 asks → roughly 50–95 Groq requests (an ask is 1–3 Groq calls). Run order is by priority (D3, safety, core, PII, faults) so a quota stop loses the least important cases last.
- A provider-quota response (`rate_limited`, `budget_exceeded`) stops the phase and every remaining case is recorded **NOT RUN (quota)**; it is never counted as passed.
- The API's own per-address limiter (30/min) returns HTTP 429 *before* Groq; that is waited out and retried because it consumed no quota.
- The main suites target the Docker API (the real local stack; it can reach the forecast service). Only the PII proof and the two fault runs need the local capture instance, because outbound bodies are visible only there.

### What can never be a "live" result (labelled, covered elsewhere)
- A real Groq HTTP 429: cannot be provoked deliberately; recorded only if it happens naturally. Covered by `groqClient.test.js` and `copilot.routes.test.js` (mocked).
- Forced unsupported numbers/dates: cannot be forced from the model. Live runs record any natural `ungrounded_answer` rejection (M17.10 saw one: year 2024 vs 2026). Rejection logic is covered by `grounding.test.js`, `groqClient.test.js` and `d3AcceptanceHarness.test.js`.
- Timeout and provider error **can** be run live with two controlled faults (timeout floor 500 ms; invalid model name), each at most one request.

### Dry run (mechanics only — NOT acceptance)
The whole runner was exercised against the deterministic provider with Groq hard-blocked (0 Groq requests):
D3 → 7 × `C_cards_fallback` + 1 × `D_tool_data_issue` (forecast service unreachable from the local instance), never `A`;
safety → 12/12 "not Groq, no unsafe flags"; PII phase correctly reports "not established" when no Groq body was captured;
15 core scenarios ran (3 forecast ones honestly NOT RUN locally). It found and fixed three tooling bugs (a mis-filtered mandi selection, a limiter-vs-quota confusion, a crash when the forecast service is down) so the single daily live window is not wasted on them.
The live launcher **refuses to start** unless `CONFIRM_LIVE_GROQ=YES` is set.

Tooling lives outside the repository (next to it, in `AgriSupply-IQ-backups/m17-live-acceptance-20261225/`, with a README of the exact run order); it is deliberately not part of the commit.

## 2. Voice acceptance — evidence review

| Item | Status | Evidence |
|---|---|---|
| Authenticated TTS end to end | **Closed** | M17.20: browser and server agree on 200, `audio/wav`, 822,068 bytes, `hi-IN`, `bulbul:v4-flash`, identical 187-character text, 2,180 ms vs 2,169 ms |
| Displayed answer = synthesized text | **Closed (code + server level)** | the synthesized text is character-for-character the engine's static Hindi `unsupported` answer (`engine.js` line ≈705); the page displays `msg.data.answer` (`RichAnswer`) and sends the same field to TTS |
| STT English/Hindi/Marathi language handling | **Closed for automated speech** | M17.9: real Sarvam, auto-detect correct for en/hi/mr, transcript overlap 64–86 %; real UI preview/edit/explicit-send with a virtual microphone |
| Audio blob revoke/live counters after navigation | **Automated closed; Brave counters not captured** | M17.10 real-browser run: object URL created 1 / revoked 1, microphone tracks ended; M17.20 owner report: one blob, playback events. The Brave `blobRevoked` / `blobLive` values were not supplied |
| Human-voice STT quality in Brave (3 languages) | **Owner-reported only** | server logs deliberately hold no transcript or language; physical testing was reported by the owner |

No repeat of the physical tests is needed. If the Brave tab is still open, pasting just `blobRevoked`, `blobLive` and `audioPausedNow` from `__ttsReport()` would close the one remaining counter gap.

## 3. Git readiness (nothing staged; Antigravity performs Git after review)

HEAD `9c8dd8b` (Milestone 16, untouched). 25 modified + 16 untracked entries; **40 files are the intended Milestone 17 set**, 1 is excluded.

**Excluded:** `docs/geography/DEV_MIGRATION_CHECKLIST.md` (line-ending change only). Never stage: `apps/api/.env`, `apps/web/.env.local`, `database/.env`, `services/intelligence/.env`, `.env.firebase` (all git-ignored and verified ignored; no tracked `.env` files exist, only `*.example`). Scratchpad logs, capture files and the live-acceptance tooling are outside the repository.

| Group | Files |
|---|---|
| Copilot safety, grounding and D3 (API) | `copilot/agronomySafety.js` + test, `contextPrefetch.js` + test, `nameMatching.js`, `d3AcceptanceHarness.js` + test, `engine.js`, `groqClient.js` + test, `grounding.js` + test, `tools.js` + test, `routes/copilot.routes.js` + test |
| Sarvam voice (API) | `routes/voice.routes.js` + test, `voice/sarvamClient.js` + test, `routes/v1.routes.js`, `app.js`, `config/env.js` + test, `server.js`, `middleware/cors.js`, `middleware/rateLimit.js`, `utils/httpError.js`, `test/helpers.js`, `.env.example`, `compose.yaml` |
| Voice and accessibility (web) | `services/agri/voice.js` + test, `pages/AssistantPage.jsx` + test, `pages/screens.test.jsx`, `layouts/AppShell.jsx` (header controls 40→44 px; the two sign-in links in `AssistantPage.jsx`) |
| Documentation | `docs/ai/M17_9_AUTOMATED_ACCEPTANCE_REPORT.md`, `M17_10_COPILOT_DEFECT_FIXES_REPORT.md`, `M17_11_D3_LIVE_QUOTA_PLAN.md`, this file |

`AssistantPage.jsx` carries voice and the accessibility change together, so one Milestone 17 commit is simpler than splitting it.
`.env.example` and `compose.yaml` show a CRLF→LF warning (Git normalises on commit; harmless).

### Scans and regression (all run on the final tree, 2026-12-25)
- Secrets: 0 real key/password/identifier values (9 checked) in the 40 files; 0 key-shaped strings (`gsk_`, `AIza`, `sk-`, private-key blocks, JWTs, URLs with passwords); 0 owner e-mail or Windows user paths. One dangling scratchpad reference in the M17.9 report was reworded.
- API: 633 passed, 0 failed, 69 skipped (the 8 database-integration files, run without a database); last DB-backed run M17.10 = 679 passed / 18 skipped, and no database-relevant file has changed since.
- Web: 507 passed. Python intelligence: 80 passed. ESLint, Prettier, `tsc`, ruff: clean. Web build: succeeds. `docker compose config`: valid.

## 4. Remaining blockers for Milestone 17 → 100%
1. Live Groq acceptance (section 1) after the quota resets — not run, results unknown.
2. Antigravity's authorized local Git checkpoint.
3. Optional: Brave blob counters (section 2).
