# FASALYTICS: Security and performance review (Milestone 14.1)

Date: 24 Dec 2026. Scope: the rebuilt development stack plus the working tree. Nothing was deployed; no production system,
Firebase setting or credential was touched. Evidence labels: **verified** (checked live or by a test run in this session),
**reported** (taken from earlier milestone documents), **not verified**.

## 1. Security

### 1.1 Results

| Area | Result | Evidence |
|---|---|---|
| Firebase token validation | Phone-provider ID tokens only, checked with the project id (no service account in the repository). A bad, missing or wrong-scheme token gives 401; a verifier outage gives 503 `AUTH_UNAVAILABLE`, logged by error code only. | **Verified** live: 401 for no token, `Bearer not.a.token`, `Basic ...`; also `PUT /me` with no token 401. Code and unit tests reviewed. |
| Identity comes only from the token | The profile owner id is the verified uid; the request body cannot choose it. | **Reported** (13.1 to 13.3) and covered by `me.routes.test.js` and `profile.disposable.integration.test.js`, which passed in this session's disposable run. |
| Farmer A cannot read Farmer B | Per-uid rows, `Cache-Control: no-store`, a two-account integration test. | Tests **verified** passing. A two-phone live test was **not repeated** this session (needs OTPs typed by the owner). Done once in Milestone 13.2 (**reported**). |
| Unauthenticated profile access | 401 on GET and PUT. | **Verified** live. |
| Rate limiting | Active: public API 300 per minute, forecasts 60, probes 120, `/me` before sign-in 120, `/me` reads 120 and writes 20 per farmer per minute, rejected tokens 60 per 10 minutes per client address. `/health` and CORS preflights are never limited. | **Verified**: `RateLimit-Policy: 300;w=60` on a live public response, none on `/health`; 19 rate-limit tests passed. The 429 path was deliberately not triggered live, to avoid locking out this machine's address in the running API. |
| CORS | Exact origin allow-list; an unknown origin gets no `Access-Control-Allow-Origin`; `Retry-After`, `RateLimit` and `RateLimit-Policy` are exposed. | **Verified** live. |
| Security headers | Helmet defaults: CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: no-referrer`, HSTS. | **Verified** live. HSTS and `upgrade-insecure-requests` are inert on plain HTTP; they matter once TLS exists. |
| Body limits | 8 KB on `/me`; a 20 KB body returns 413 `PAYLOAD_TOO_LARGE`. | **Verified** live. |
| Error messages | Uniform `{error:{code,message,requestId}}`; no stack traces, paths or SQL in unknown-route (404), bad-parameter (400), too-large (413) and 401 responses. | **Verified** live. |
| Trust proxy | `API_TRUST_PROXY=0` (the socket address is used). | **Verified** in compose and `/me` behaviour; must be set correctly in production (below). |
| Secrets in Git | 63 changed and new files scanned against the 10 real secret values in the five git-ignored env files (passwords, key, URL passwords) and against key and private-key patterns: **0 hits**. The five env files are git-ignored. Four test fixtures contain obviously fake passwords. | **Verified.** |
| Secrets in logs and output | API, web and intelligence logs after all testing contain no token, password or key. The sync report and log were checked for the key. The API key and DB credentials were never printed in this session. | **Verified.** |
| Database privileges | `db:verify` 82 of 82 on a fresh database with the ingestion role mandatory; the application role is read-only except for the two profile tables; profile tables are private to it (ingestion, reviewer and approver roles have none); `db:inspect` `privilegesDigest 7efd7b285ed94e21` unchanged on the development database before and after the session. | **Verified** (disposable run and read-only inspect). |
| Container hardening | `cap_drop: ALL`, `no-new-privileges`, read-only root filesystem for api and intelligence, ports bound to 127.0.0.1, intelligence not published, no admin or migrator credentials in the API container. | **Verified** in `compose.yaml` and by the running stack. |
| Public readiness endpoints | `/ready` and `/health/dependencies` answer without authentication and name the dependencies, their health and latency. Rate-limited (120 per minute). | **Verified** live. No credentials or hostnames are exposed; still more than a public site should say. |
| Dependencies | `npm audit`: `apps/api` 0 (0 production), `apps/web` 0 (0 production), `database` 4 moderate, 0 production. The four are `drizzle-kit` to `@esbuild-kit` to esbuild (development tooling; the only offered fix is a 1.0 beta of `drizzle-kit`). | **Verified** (fresh `npm audit`). Python packages were not audited in this session (**not verified**). |

### 1.2 Issues found and fixed in this session

| Issue | Severity | Fix |
|---|---|---|
| Daily sync could report success on an empty or partial run, reuse stale cached days, and run twice at once. | Data reliability | Stage 5D hardening (exit codes, forced re-read, lock, secret-free report). |
| The sync's CLI would have accepted `--allow-new-markets` in a recurring job. | Data integrity | Refused in daily mode. |
| `db:verify`-style safety: development database writes require two explicit flags in the sync CLI and a typed or `--yes` confirmation. | Safety | Confirmed working by test and by design; wrapper never adds them by default. |

No authentication or authorisation defect was found. No secret was found in the repository.

### 1.3 Remaining risks

1. **Revoked or disabled Firebase accounts are not detected** until their ID token expires (up to an hour). Checking needs a service account, which the repository deliberately does not hold. Not implemented, not tested, not claimed.
2. **Rate limits live in each API process's memory.** One instance only; several instances need a shared store. Behind a proxy, `API_TRUST_PROXY` must equal the number of proxies, or every farmer behind it shares one limit (or the header can be spoofed).
3. **SMS abuse (pumping)** is limited only by Firebase quotas and region policy. Not tested with real SMS.
4. **No TLS** in this stack. Credentials of farmers (ID tokens) would cross the network in clear text without it.
5. **Public `/ready` and `/health/dependencies`** (above).
6. **No account or profile deletion** endpoint.
7. Development stack only: CORS allows `http://localhost:5173`; the web container runs Vite's dev server.
8. `drizzle-kit` advisories (4 moderate, tooling only); Python dependencies not audited.
9. The one-use reference-loader login still holds `SELECT` on all tables (blocked in practice by its fingerprint check).
10. A leftover stopped container `fasalytics-inspect-d42b92` (from 18 Oct 2026, exited) exists on this machine; it was not created in this session and was not touched.

### 1.4 Production-only configuration still needed

TLS termination and HSTS preload decision; `API_TRUST_PROXY` set to the real proxy count; `API_CORS_ORIGINS` set to the production origins only;
Firebase authorised domains, reCAPTCHA/App Check and an SMS region allow-list with a spending cap; a shared rate-limit store (Redis or the gateway's);
secrets from a secrets manager (not env files); network-restricted database with the same least-privilege roles; the public readiness endpoints
moved behind an internal network or a token; centralised log shipping with the same redaction; alerting on the sync exit codes; backups with restore drills;
a decision on revoked-token checking (service account held server-side) and on account deletion.

## 2. Performance

All figures: warm cache unless stated, Windows 11 with Docker Desktop, loopback, single client, measured with `127.0.0.1`
(see 2.3 for why not `localhost`). Not a load test.

### 2.1 Measurements

| Endpoint | First call | Median of 3 | Response size |
|---|---:|---:|---:|
| `GET /commodities?limit=500` | 10 ms | 8 ms | 144 KB |
| `GET /states` | 9 ms | 5 ms | 8 KB |
| `GET /mandi-prices/summary` Potato, 90 days, all India | 906 ms | 819 ms | 25 KB |
| `GET /mandi-prices/summary` Potato, 1 day | 292 ms | 292 ms | 3 KB |
| `GET /mandi-prices/latest` Potato, limit 100 | 205 ms | 152 ms | 144 KB |
| `GET /mandi-prices` Potato, 1 day, limit 100 | 11 ms | 10 ms | 112 KB |
| `GET /forecasts/eligible-markets` page of 100 (warm) | 5 to 23 ms | 5 to 6 ms | 59 KB |
| `GET /forecasts/mandi` one mandi | 99 / 47 / 58 ms (Potato / Onion / Wheat) | 94 / 47 / 40 ms | 16 to 18 KB |
| **Cold** `eligible-markets` (first call after an API restart) | 4.0 s for 20, 8.7 s for 100 | n/a | |
| **Cold** walk of a whole list | Potato 47 s, Onion 26 s, Wheat 7 s | n/a | |

### 2.2 Findings

* The heaviest warm endpoint is the all-India 90-day summary at about 0.8 to 0.9 s, which now computes the exact daily median with `percentile_cont` over all matching quotes (including open conflicts) with a 60-day causal look-back. Acceptable for a dashboard that loads it once, but it is the first thing to watch as the daily sync grows the data. Not changed: no new indexes or migrations were allowed, and correctness was not traded for speed. (Migration 0010's partial index on open mandi conflicts is already in place.)
* **Cold-start cost** of the forecast-ready list: each candidate mandi is verified by the intelligence service (6 at a time, results cached 10 minutes per mandi, candidates cached too). The web page asks for 24, so the first visitor after an API restart or after the cache expires waits about 4 s. Options, in order of value: (a) a warm-up request after deploy (documented in the developer runbook), (b) a longer cache lifetime (data changes once a day, so 60 minutes would be safe), (c) serve the stale list while refreshing. Not changed in this session.
* Response sizes are reasonable; `/latest` with 100 rows is 144 KB (each row repeats provenance). Pagination exists everywhere.
* The web app issues duplicate list requests on filter changes (the first is aborted, visible as `ERR_ABORTED`); correct behaviour, but the debounce is short.
* Forecast calculation is cheap (40 to 100 ms per mandi including the HTTP hop); the backtest is the cost, and it is bounded by the 5,000-row input cap.

### 2.3 Measurement caveat

On this machine, `localhost` resolves to IPv6 first and falls back to IPv4, adding about 0.2 s per call in curl and 2 s in Python
`urllib` (`/health` takes 3 ms on `127.0.0.1`). The first measurements in this session showed a constant "2.1 s" for every
endpoint; it was this artefact, not the API. Browsers use happy-eyeballs and are not affected.

### 2.4 Recommendations

1. Raise the forecast-ready cache lifetime to 30 to 60 minutes and add a post-deploy warm-up.
2. Put a response cache (`ETag` or a short `max-age`, already `private, max-age=60`) behind a CDN or proxy in production.
3. Re-measure the 90-day summary after the daily sync has run for a month and after Tomato and Rice are added.
4. Add Python dependency auditing (`pip-audit`) to CI.
