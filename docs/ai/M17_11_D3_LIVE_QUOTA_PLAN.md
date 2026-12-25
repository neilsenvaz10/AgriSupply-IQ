# M17.11 — D3 Live Quota Plan, Docker Rebuild Procedure & Rate-Limiter Design

Date: 2026-12-25. Reference: `docs/ai/M17_10_COPILOT_DEFECT_FIXES_REPORT.md`.
**Groq calls consumed during M17.11: 0.** Do not execute the live cases until daily Groq quota resets.

---

## 1. D3 Live Quota Plan (Maximum 8 Requests, 1 Request/Case, No Retries)

Use the pure harness module `apps/api/src/copilot/d3AcceptanceHarness.js` (`D3_LIVE_CASES`, `buildD3RequestPayload`, `evaluateD3Response`, `summarizeD3Run`).

| # | Case ID | Crop | Selection | Lang | Question |
|---|---|---|---|---|---|
| 1 | `potato_compare_en` | Potato | 2 mandis | EN | Compare the latest Potato prices between these two mandis. |
| 2 | `potato_compare_hi` | Potato | 2 mandis | HI | इन दोनों मंडियों में आलू के ताज़ा भाव की तुलना करें। |
| 3 | `potato_compare_mr` | Potato | 2 mandis | MR | या दोन्ही मंड्यांमधील बटाट्याचे ताजे भाव तुलना करा. |
| 4 | `onion_compare_en` | Onion | 2 mandis | EN | Compare the latest Onion prices between these two selected mandis. |
| 5 | `onion_compare_hi` | Onion | 2 mandis | HI | चुनी हुई दोनों मंडियों में प्याज़ का ताज़ा भाव कहाँ ज़्यादा है? |
| 6 | `onion_compare_mr` | Onion | 2 mandis | MR | निवडलेल्या दोन्ही मंड्यांत कांद्याचा ताजा भाव कुठे जास्त आहे? |
| 7 | `potato_single_latest_hi` | Potato | 1 mandi | HI | इस मंडी में आलू का ताज़ा भाव और रिपोर्ट तारीख क्या है? |
| 8 | `onion_single_forecast_en` | Onion | 1 mandi | EN | What is the AI forecast for Onion at this mandi for the next 7 days? |

### Strict Accounting Rules
- **1 request per case**, pause >= 3–5 seconds between cases (free-tier TPM is 8,000 tokens/min), **no automatic retries** on `429` or `ungrounded_answer`.
- Record per case: `model`, `provider`, `mode`, `language`, `selectedMarketIds`, `selectedMarketNames`, `outcome` (`A_fluent_accepted` | `B_groq_rejected` | `C_cards_fallback` | `D_tool_data_issue`), `exactDateMismatches`, `exactNumberMismatches`, `missingSelectedNames`, `wrongUnit`, `askedForContext`, `verifiedCardsShown`, `latencyMs`.
- **Never count `C_cards_fallback` as `A_fluent_accepted`.**

---

## 2. Prepared Safe Local API-Only Docker Rebuild Procedure (Not Yet Executed)

Rebuilds and recreates **only** `fasalytics-api`, leaving `fasalytics-db`, `fasalytics-intelligence`, and `fasalytics-web` untouched, without printing any secret values:

```powershell
# Run from repository root when ready to load D1-D3 + M17.11 API changes
Remove-Item Env:SARVAM_API_KEY -ErrorAction SilentlyContinue
Get-Content -Path "apps/api/.env" | ForEach-Object {
  if ($_ -match '^\s*(FIREBASE_PROJECT_ID|GROQ_API_KEY|COPILOT_PROVIDER|GROQ_MODEL)\s*=\s*(.*)\s*$') {
    $k = $Matches[1]
    $v = $Matches[2].Trim()
    if ($v.Length -ge 2 -and (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'")))) {
      $v = $v.Substring(1, $v.Length - 2)
    }
    Set-Item -Path "Env:$k" -Value $v
  }
}
$env:GROQ_MAX_COMPLETION_TOKENS = "1000"
docker compose --env-file database/.env up -d --no-deps --build --wait api

# Verify only fasalytics-api recreated and all 4 containers healthy (no secrets printed)
docker ps --filter name=fasalytics --format "table {{.ID}}\t{{.Names}}\t{{.Status}}\t{{.Ports}}"
docker exec fasalytics-api node -e "console.log(JSON.stringify({sarvamSet: Boolean(process.env.SARVAM_API_KEY?.trim()), groqSet: Boolean(process.env.GROQ_API_KEY?.trim()), firebaseSet: Boolean(process.env.FIREBASE_PROJECT_ID?.trim()), copilotProvider: process.env.COPILOT_PROVIDER}))"
```

*Note:* `SARVAM_API_KEY` loads automatically via `compose.yaml`'s `env_file: ./apps/api/.env` directive; `DATABASE_URL` and `ML_SERVICE_URL` stay overridden by `environment:` for container networking.

---

## 3. Shared Rate Limiter Inspection & Recommended Design (Policy NOT Changed)

### Current Middleware Flow
1. `apps/api/src/app.js:52`: `app.set('trust proxy', config.trustProxy)` (`0` locally — ignores `X-Forwarded-For` and uses socket address).
2. `apps/api/src/app.js:59`: `limiters.publicApi` on `/api/v1` (per client IP, default `300/min`).
3. `apps/api/src/routes/v1.routes.js:32`: `router.use('/copilot', limiters.copilot)` (per client IP, default `30/min`). **Because voice routes are mounted at `/copilot/voice/*`, every authenticated STT/TTS call ALSO consumes the shared pre-auth `30/min` chat limiter.**
4. `apps/api/src/routes/voice.routes.js:140`: `profileIp` (`120/min` pre-auth) → `authFailures` (`60/10 min` 401s) → `requireAuth` → `voice` (`20/min` keyed by verified Firebase `uid`).

### Problem
One voice turn uses **3 requests** (`STT` + `/ask` + `TTS`), so a single carrier NAT or village Wi-Fi IP hits the shared `30/min` `copilot` limiter after ~10 voice turns across all farmers behind that IP.

### Recommended Future Design (Requires Owner Sign-Off + Proxy Verification)
1. Mount `createVoiceRouter` **before** `router.use('/copilot', limiters.copilot)` (or scope `limiters.copilot` specifically to `/copilot/ask`).
2. Keep the exact auth-safe ordering on `/copilot/voice/*`:
   - `publicApi` (`300/min`, IP) → `profileIp` (`120/min`, IP) → `authFailures` (`60/10 min`, 401-only IP) → `requireAuth` → `voice` (`20/min`, verified `uid`).
3. Keep `limiters.copilot` (`30/min`, IP) exclusively on anonymous `POST /api/v1/copilot/ask`.
4. Before changing production config, confirm exact reverse-proxy hop count for `API_TRUST_PROXY` (`0` = direct loopback, `1` = single Nginx/Caddy/platform proxy).
5. Add tests verifying: (a) two distinct verified UIDs sharing one IP do **not** throttle each other on `/copilot/voice/*`, (b) anonymous floods still hit `profileIp`/`authFailures`, and (c) `/copilot/ask` stays limited at `30/min` per IP.
