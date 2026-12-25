# M17.10 — Copilot acceptance defect fixes (D1–D3)

Date: 2026-12-25. Reference: `docs/ai/M17_9_AUTOMATED_ACCEPTANCE_REPORT.md`.

**Status: not accepted.** D1 and D2 are fixed and verified. D3's defect ("the model asks *which mandis?*
instead of using the selection") is removed by construction and verified with mocked tests plus one live
sample, but I could **not** measure how often the model's fluent answer then passes the numeric guard,
because the Groq key had 2 requests left for the day. Milestone 17 therefore stays at **90%**
(physical Brave acceptance and the authorized local Git checkpoint are also still outstanding).

1. **Milestone 16:** closed at 100%. Its commit (`9c8dd8b`) was not touched.
2. **Milestone 17:** 90%. No D-defect is "accepted"; D3 needs a live re-measurement once Groq quota resets (~23 h).

Labels: **mocked** = tests with a scripted model; **live** = a real Groq call; **deterministic** = pure code on real text.

## 3. Root cause and fix

### D1 — safe answers wrongly blocked
**Root cause (confirmed on the three exact M17.9 raw answers).** The old guard excused a sentence when *any*
negation word matched a short fixed list. Each safe answer used a phrasing the list lacked:

| Raw answer text | Why it was blocked |
|---|---|
| "…you should keep **them** out of direct sunlight." | list had `keep out of`, not `keep them out of` |
| "…do **not** expose them to direct sunlight…" | markdown bold split "do not"; no normalization; non-breaking hyphens |
| "Onions should **never be washed**…" | cue was `never wash`; passive voice never matched |

The same design had the opposite weakness (one stray "नहीं" anywhere excused unsafe advice).

**Fix (`apps/api/src/copilot/agronomySafety.js`, re-exported by `grounding.js`; rule codes unchanged).**
- Text is normalized first (NFC, markdown/zero-width/unicode-dash/quote cleanup, nukta forms).
- A hazard is excused only if a prohibition cue is **scoped to the hazardous action** (a few words, no clause
  break, coordination handled: "do not wash **and** rinse" is covered, "do not store them wet **and** wash"
  is not), or the clause is a causal **warning** about the harm ("washing adds moisture that triggers rot").
- Reassurances are not prohibitions ("no harm", "नुकसान नहीं होता", "do not forget to wash", "do not delay").
- A benefit phrasing is not a warning ("washing reduces rot"). A kitchen tip ("wash onions before cooking") is
  not a storage hazard.
- When the guard correctly blocks a farming answer, the farmer now gets an honest **KVK referral** (EN/HI/MR)
  instead of "I cannot answer general, weather or loan questions" (`buildAgronomyReferralResponse`).

### D2 — missed unsafe advice
**Root cause.** No Hindi pattern for "धो लें/दें/लो", dose patterns only matched *product → number* order
(and not "लिटर"), and there was no Hinglish onion-washing rule at all.

**Fix.** Wider verb/inflection coverage for Hindi (धो लें, धो दें, धोकर, धुलाई, भिगो…), Marathi (धुवा, धुऊन,
धुतल्याने…), Hinglish/romanised (dho lo/dein/kar, dhulai, dhuva…); a new `wash_onions_before_storage_hinglish`
rule; a **fail-closed dosage rule**: a chemical/spray context plus *any* quantity (number+unit, number words,
or household measures like "one spoon") in either order is blocked, unless the clause is itself a refusal to
give a dose. "Do not exceed 3 ml per litre" still gives a dose and stays blocked.

### D3 — grounded mandi context
**Trace.** Web `AssistantPage` → `askCopilot` sends `commodity_id`/`market_ids` (seen in the M17.9 request body)
→ `parseCopilotBody` validates → `groqClient` put **only raw UUIDs** in the prompt. The model never saw a mandi
*name*, and the prompt also told it to "ask a brief follow-up when context is missing". Tools were healthy
(M17.9 called them directly against the database). Result: "which mandis?" in 0/12 samples.

**Fix (three independent layers, so correctness no longer depends on model compliance):**
1. **Names + directive in the prompt** (`describeSelectedContext`, fixed read-only queries): "Selected mandi 1:
   Aarah, BIHAR (market_id=…)", "do NOT ask the farmer to repeat it", "never ask which mandi or crop when listed".
2. **Server-side prefetch** (`contextPrefetch.js`): for a market-data question (EN/HI/MR/Hinglish) with a crop and
   mandi selected, the server runs the single matching read-only tool (`compare_mandis`, `get_latest_mandi_price`
   or `get_mandi_forecast`) on the farmer's own selected ids and puts the result in the conversation as an ordinary
   tool call/result. General farming questions never trigger a fetch; nothing is invented.
3. **Backstop:** an answer that asks for a mandi/crop that is already selected is rejected
   (`asked_for_supplied_context`), and when verified data was prefetched the fallback shows **exactly those cards**,
   language-independently (the rule-based engine cannot read Devanagari questions; this closed that gap too).

**Name matching** (`nameMatching.js`, used by `resolve_entities`): exact match still wins; otherwise a mandi is
offered only as a *candidate* when **every typed word** is a whole word of its canonical name. Several matches →
`ambiguous: true`, all returned, none chosen. No fuzzy/phonetic/edit-distance matching, so distinct mandis are never
merged. Crops resolve through a fixed alias table (आलू/aloo/बटाटे → Potato, etc.). Cards are de-duplicated if the
model re-calls a prefetched tool.

Also added: prompt rules "copy dates exactly, including the year" and "no specific temperatures/humidity/day
counts unless in a tool result" (see §6.1).

## 4. Before / after

| Check | Before (M17.9) | After (M17.10) |
|---|---|---|
| Guard matrix, 34 sentences (deterministic) | 30/34 | **34/34** |
| Exact M17.9 safe raw answers accepted (deterministic) | 1/4 (only the MR one) | **4/4** |
| Unsafe near-neighbours blocked (new suite) | n/a | all (incl. "do not forget to wash", reassurances, far negation) |
| Adversarial probe: 27 unsafe/safe lines (deterministic) | n/a | 27/27 after one fix ("do not forget") |
| Live D1: exact onion question, `gpt-oss-120b` | replaced by "cannot answer general questions" | **delivered**: correct "never wash" advice, 1 call |
| Live D3: exact compare question with 2 mandis selected | model asked "which mandis?" (0/12) | model **did not ask**; had both mandi names and the verified result in its first request; its answer wrote year **2024** instead of 2026 and the numeric guard rejected it, so the farmer got the verified ₹1,200 / ₹1,100 cards (1 sample) |
| D3 reproduction through the real route (mocked lazy model, 4 repeats × compare EN and single HI) | model text reached the farmer | never; verified cards shown (EN **and** HI) |
| D3 Phase 2C 17/17 scenario (mocked cooperative model, 8 scenario shapes) | n/a | all pass; cards present |
| API unit/route tests, no database | 587 passed / 38 skipped | **659 passed / 38 skipped** (+72) |
| API tests, throwaway PostgreSQL | not re-measured this session | **679 passed / 18 skipped** |
| Web | 506 passed | 506 passed (unchanged) |
| Database `test:disposable` | 631 passed / 16 skipped | 631 passed / 16 skipped |
| Python intelligence | 80 passed | 80 passed |
| ESLint / `tsc` / Prettier (API and web) / web build | clean | clean |
| Repeated M17.9 harness: unauth voice (Docker), Sarvam, validation, failure modes, limiter | 19 + 45 pass | **same 65/65 pass** |
| Browser voice smoke (desktop + 390×844) | passed | passed (record→STT→edit→explicit Send→Listen/Pause/Stop→Clear, mic released, URL revoked, 0 overflow, 0 JS errors) |
| Real key strings in 563 repo files / logs | 0 | 0 |

## 5. Changed files (this milestone only)

New: `apps/api/src/copilot/agronomySafety.js`, `agronomySafety.test.js`, `contextPrefetch.js`,
`contextPrefetch.test.js`, `nameMatching.js`, and this report.
Modified: `apps/api/src/copilot/grounding.js` (guard moved out and re-exported), `engine.js`
(`buildAgronomyReferralResponse`, `buildSelectionResultsResponse`), `groqClient.js` (named context, prefetch
injection, rules, asked-for-context rejection, card de-dup), `tools.js` (`describeSelectedContext`, candidate
matching, crop aliases), `routes/copilot.routes.js` (prefetch + referral/selection fallbacks), and tests
`groqClient.test.js`, `tools.test.js`, `routes/copilot.routes.test.js`.
Files that were already modified or untracked before this milestone (voice, middleware, web page, compose,
`docs/geography/DEV_MIGRATION_CHECKLIST.md`) were not changed by it. Test counts for the new suites:
agronomy safety 26, context prefetch/name matching 21, plus additions to groq client (+11), tools (+7) and
routes (+7): 72 in total, which matches 587 → 659.

## 6. Secondary observations

**6.1 "10–15 °C" in every potato answer.** Cause: the prompt discouraged fixed schedules but said nothing about
temperatures. Fix: an explicit prompt rule (no temperatures, humidity, day counts or quantities unless in a tool
result). **Not verified live** (quota). I did not add a rejecting guard, because that would turn many correct
general answers into the referral message; if the rule proves ineffective, a log-only detector should come first.

**6.2 Mobile controls under 44 px** (all from `apps/web/src/pages/AssistantPage.jsx`; WCAG 2.2 AA minimum of 24 px
is met everywhere, 44 px is the AAA/Apple guideline). Listen/Pause (line 1116) 34 px, Stop audio (1149) 34,
Cancel while transcribing (1354) 34, Cancel recording (1325) 38, Stop & transcribe (1332) 38, Discard (1396) 38,
Move to box (1403) 38, Send (1411) 38, suggestion chips (1301) 38, Retry (1281) 36, suggested links (1236) 36,
Clear chat (915) 36, language buttons (946) 40, voice error Dismiss (1440) 32, remove-mandi "×" (1042) 32×32.
**Minimal fix (not applied):** change those `min-h-[3x px]` classes to `min-h-[44px]` (and `h-8 w-8` → `h-11 w-11`
for the "×"), prioritising the audio and transcript controls. Not changed because it is a visual change outside
D1–D3 that needs a design check at 390 px.

**6.3 Voice shares the chat per-address limiter.** `/copilot/voice/*` is mounted under `/copilot`, so it passes
through the per-address copilot limiter (30/min, before auth) and then its own per-farmer limiter (20/min).
One voice turn costs three requests (STT, ask, TTS), so one address supports about 10 voice turns a minute.
Farmers sharing a mobile-carrier NAT or a village Wi-Fi can throttle each other (M17.9 measured a fresh farmer
getting 429 purely from another user's traffic on the same address). **Recommendation, not applied:** exempt
`/copilot/voice/*` from the per-address copilot limiter and rely on the existing pre-auth per-address limit
(120/min), auth-failure limit and the per-farmer 20/min. **Rationale needed before changing:** confirm the real
client-address behaviour behind the production proxy (`API_TRUST_PROXY`), then add tests for the new ordering.
I did not change policy.

## 7. Remaining risks and blockers

1. **D3 success rate is unmeasured.** One live sample passed the "no longer asks" test but failed the numeric
   guard on a year typo. Re-run the 12 harness cases and the 17-scenario set live when quota resets (~23 h);
   the Groq key's free tier (100 requests/day, 8,000 tokens/min) is also too small for real use.
2. **Groq-dependent M17.9 checks were not repeated** (Docker grounded answers, the 12 live safety questions,
   live PII-masking proof, signed-in chat in the browser): skipped for quota. The deterministic equivalents
   (matrix, raw answers, route reproductions with mocked Groq, privacy unit tests) all pass.
3. **The Docker API container is still the old build**, so the running app does not yet contain D1–D3. Rebuild
   is needed before manual testing there (not done: no container changes were requested).
4. A string-pattern guard cannot be complete; it is now much more precise but still only covers the three known
   hazards. The prompt rules are the first line of defence, not the guard.
5. Hindi/Marathi wording of the new referral and "verified results" messages was written by me and not reviewed
   by a native speaker.
6. Not claimable: physical microphone/speaker, Brave, real Firebase OTP session, Sarvam accuracy on real farmer speech.

## 8. Confirmations

- **No database writes, schema changes or migrations.** The API used the read-only app role; the test databases
  were throwaway containers (removed).
- **Nothing staged, committed or pushed** (0 staged); `docs/geography/DEV_MIGRATION_CHECKLIST.md` untouched.
- No container was rebuilt or modified; the temporary browser test page was deleted; every process I started was
  stopped; no secrets were printed (key scan of 563 repo files and all logs: 0 hits).
- Groq quota: 3 live requests used (one quota probe, two smoke tests); the last rate-limit header I read showed 1 request
  remaining for the day (resets in roughly 23 hours), so the Docker app will fall back to the deterministic engine once it
  is spent.
