# Farmer authentication and saved profiles (Milestone 13.1)

> **Status:** implemented and tested with a fake Firebase (unit tests) and a real disposable PostgreSQL. In Milestone 13.2
> it was also exercised against a real Firebase project with **Firebase test phone numbers** (no SMS sent): sign-in, profile
> save, reload, sign-out and two-account isolation passed against local servers and a disposable database (section 7).
> Milestone 13.3 added rate limiting, dependency updates and the `db:verify` safety rules. Nothing here has been deployed,
> and migration 0009 is **not yet applied to the development database**.

## 1. Product decision

| Public (no sign-in) | Needs sign-in |
| --- | --- |
| `/dashboard`, `/markets`, `/commodities`, `/forecast`, every existing `GET /api/v1/...` endpoint, `/health*`, `/ready` | `/profile` and the personal endpoints `GET /api/v1/me`, `PUT /api/v1/me` |

A farmer browses prices and AI forecasts without an account. Signing in only unlocks saving a preferred state,
district, mandi and followed commodities. Public requests never carry a credential: the web API client adds an
`Authorization` header only when a call passes a token, and only the profile calls do.

## 2. How a request is authenticated

1. The farmer signs in with a mobile number (`+91` only) and a six-digit SMS code through Firebase Authentication
   in the browser (modular SDK, invisible reCAPTCHA). The session persists across reloads (browser local persistence)
   until sign-out.
2. For a personal call the web app asks Firebase for a current **ID token** and sends it as
   `Authorization: Bearer <token>`. On a 401 it refreshes the token once and retries.
3. Express (`middleware/requireAuth.js`) verifies the token with `firebase-admin` (`auth/firebaseVerifier.js`):
   signature against Firebase's public keys, issuer and audience for **this** project, expiry. It also requires the
   token's sign-in provider to be `phone`, so another provider enabled later in the console cannot create farmer
   accounts by accident.
4. The identity is the verified `uid`, stored in `res.locals.auth`. **Nothing the client sends can name a user:** the
   `PUT` body rejects unknown fields (so `uid`, `firebase_uid`, ... are refused with 400), and the repository functions
   take the uid as an argument, never from a request field. Every SQL statement is scoped by it.

| Situation | Response |
| --- | --- |
| No, malformed or oversized `Authorization` header | `401 UNAUTHENTICATED` + `WWW-Authenticate: Bearer` |
| Token expired, wrong project, bad signature, not a phone sign-in | `401 UNAUTHENTICATED` (same body: no oracle) |
| `FIREBASE_PROJECT_ID` not configured, or Firebase's key endpoint unreachable | `503 AUTH_UNAVAILABLE` (never "allow anyway", never a 401 that would sign a farmer out) |

## 3. What is stored

Table `farmer_profile` (migration `0009_farmer_profiles`): an internal id, the Firebase uid, `preferred_state_id`,
`preferred_district_id`, `preferred_market_id`, timestamps; table `farmer_profile_commodity`: followed commodities
(at most 20). All of them are references to the existing registries.

**Not stored anywhere:** phone number, name, OTP, password, ID token. Firebase holds the phone number; this
database never sees it. `GET /api/v1/me` returns the saved choices (ids and names) and never the uid, phone or token.
Responses carry `Cache-Control: no-store`.

Consistency is enforced twice: the API checks that every id exists, the district belongs to the state, and the mandi
belongs to the state (and to the district when the mandi's district is resolved); a database trigger
(`farmer_profile_location_guard`) refuses an inconsistent row from any writer.

**Privileges.** The API's database role was read-only on all agricultural data (migration 0004). It keeps that, and
gains exactly: `SELECT, INSERT, UPDATE` on `farmer_profile` (profiles are never deleted by the API) and
`SELECT, INSERT, DELETE` on `farmer_profile_commodity` (the crop list is replaced, never updated). No `TRUNCATE`,
no other table. **No other role holds any privilege on these two tables:** development gives the ingestion role
`SELECT, INSERT` on every new table through default privileges, so migration 0009 first revokes everything from every
non-owner role except the application role (recognised as the one that may write `system_metadata`), and
`src/ingest/privileges.js` excludes the profile tables when the ingestion grant script is re-run. `database/src/verify.js`,
the fresh-migration test and `farmerProfile.integration.test.js` (which reproduces development's default privileges, the
ingestion role, a stray role and the reviewer/approver groups) assert exactly this.
*Residual note on the one-use reference loader* (`src/reference/devLoad/loaderRole.js`): its login is created with
`SELECT` on all tables because its own self-check requires that. It cannot be re-used on a database that holds the profile
tables, because it also refuses to run when the live table fingerprint differs from the authorised baseline, and the
fingerprint lists every base table (the two profile tables included). If it is ever adapted, exclude the profile tables
from its grants and from its self-check first.

**Rollback.** Drizzle migrations are forward-only; the tested reversal is `database/rollback/0009_farmer_profiles.down.sql`
(deletes both tables and the journal row; refuses to run if a later migration exists). It is rehearsed in
`database/src/farmerProfile.integration.test.js`. Take a backup before applying 0009 to any real database.

## 4. Configuration (no secret is needed for verification)

| Where | Variable | Notes |
| --- | --- | --- |
| API (`apps/api/.env` or repo-root `.env`; Compose passes it through) | `FIREBASE_PROJECT_ID` | Public identifier, e.g. `my-project-12345`. Empty = personal endpoints answer 503; public ones are unaffected. |
| Web (`apps/web/.env.local`, git-ignored; Compose passes them through) | `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, optional `VITE_FIREBASE_APP_ID` | Public web-app identifiers that ship in the browser by design. Empty = `/profile` says sign-in is not available. |

**No service-account key is used.** Token verification needs only the project id. `FIREBASE_SERVICE_ACCOUNT_PATH`
was removed from `.env.example` so nobody is invited to store a key. If a service account is ever needed (for example
to revoke sessions), it goes in a git-ignored `secrets/` path (already ignored: `service-account*.json`,
`firebase-adminsdk*.json`), never in the repository, a `VITE_*` variable, chat or a log.

## 5. Firebase Console steps (done by the project owner, not by this repository)

1. Create or choose a Firebase project. Note its **project id**.
2. **Build > Authentication > Get started > Sign-in method:** enable **Phone**.
3. **Authentication > Settings > SMS region policy:** allow **India (+91)**; deny the rest unless needed.
4. **Authentication > Settings > Authorized domains:** `localhost` is present by default; add the real web domain
   before any deployment. (Phone sign-in fails with `auth/unauthorized-domain` otherwise.)
5. **Project settings > General > Your apps > Add app > Web**; copy the four config values into
   `apps/web/.env.local`, and the project id into `FIREBASE_PROJECT_ID` for the API. Do not paste them into chat;
   they are not secret, but the habit matters.
6. For development, use **Authentication > Sign-in method > Phone > Phone numbers for testing** to register a test
   number and a fixed code. This avoids sending real SMS and avoids quota. Those values live only in the console.
7. Check **quotas and billing** for SMS in the console before real users (SMS beyond the free allowance needs a
   billing plan; verify the current limits there, they are not stated by this repository).
8. Optional hardening in Google Cloud Console > APIs & Services > Credentials: restrict the browser API key to your
   web origins and to the Identity Toolkit API.

## 6. Rate limiting (Milestone 13.3)

Implemented in `apps/api/src/middleware/rateLimit.js` (library: `express-rate-limit`), mounted before body parsing. Limits
are per client address unless stated, per minute unless stated, and **generous on purpose**: many farmers share one address
behind a mobile carrier's NAT, so the limits stop floods, not browsing.

| Limiter | Applies to | Default |
| --- | --- | ---: |
| public | every `/api/v1` request | 300 |
| forecast | `/api/v1/forecasts/*` (database read plus a call to the intelligence service) | 60 |
| probes | `/ready`, `/health/dependencies` (they probe PostgreSQL and the intelligence service) | 120 |
| profile (address) | `/api/v1/me` before authentication, protects token verification | 120 |
| auth failures | rejected tokens (401) only, per 10 minutes; successful requests never count | 60 |
| profile read / write | `GET` / `PUT /api/v1/me` **per signed-in farmer** (verified uid) | 120 / 20 |

Liveness `/health` and CORS preflights are never limited. A limited request gets `429` with the standard error body
(`RATE_LIMITED`), `Retry-After`, the `RateLimit` / `RateLimit-Policy` headers (exposed to the browser through CORS) and
`Cache-Control: no-store`; the web app shows "Too many requests... wait a moment". Every limit is tunable with
`RATE_LIMIT_*` variables, and switching the limiter off is refused when `NODE_ENV=production`.

**Client address.** By default the socket address is used and `X-Forwarded-For` is **ignored**, so a caller cannot dodge a
limit by forging it. Behind a reverse proxy set `API_TRUST_PROXY` to the number of trusted proxies; otherwise every farmer
would share the proxy's address and one limit. IPv6 clients are counted by network, not by single address.

**Limits of this design.** Counters live in the memory of one API process: each instance counts separately, and a restart
resets them. That is adequate for the current single instance; running several instances needs a shared store (for example
Redis) before the limits mean what they say. OTP abuse (SMS pumping) is limited by Firebase's own quotas, reCAPTCHA and the
SMS region policy, not by this API. Nothing is logged with a client address, uid, token or phone number; a limit being
reached is logged once per window with the limiter name and path only.

## 7. Known limits

- **Revoked tokens are not detected.** The API checks signature, issuer, audience, expiry and the phone provider, but not
  whether Firebase has revoked the session (`checkRevoked`), because that needs a service-account credential this
  repository deliberately does not hold. A token stays acceptable until it expires (about one hour). This is *not*
  implemented and *not* tested; do not describe it as present.
- No account deletion or data export endpoint (the API role cannot delete profiles by design; a deletion workflow needs its own
  reviewed design).
- Language and alert preferences on the profile page remain "not available yet".
- `GET /health/dependencies` and `/ready` are unauthenticated and name the infrastructure behind the API (now rate limited);
  restrict them to internal probes before any public deployment.
- Dependencies: see `docs/security/DEPENDENCY_AUDIT.md` (0 open advisories in both apps after Milestone 13.3).

## 8. Manual check against a real Firebase project (performed in Milestone 13.2)

With the console configured and the stack running: open `/profile`, sign in with a Firebase **test** number and code, save a
profile, reload (still signed in), sign in with a second test number (empty profile), sign out. Repeat after any change to
authentication, the router or the Firebase SDK. Done in Milestone 13.2 with two test numbers against a local API and web
server and a throwaway PostgreSQL; **not yet done against the Docker stack** (its images predate Milestone 13.1) and not with a
real SMS.
