# Farmer authentication and saved profiles (Milestone 13.1)

> **Status:** implemented and tested with a fake Firebase (unit tests) and a real disposable PostgreSQL. **Not yet
> exercised against a real Firebase project**: that needs the console configuration in section 5 and a manual
> sign-in test (section 7). Nothing here has been deployed.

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
no other table. `database/src/verify.js` and the fresh-migration test assert exactly this.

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

## 6. Known limits (not done in 13.1)

- No rate limiting in Express yet (planned with production hardening). OTP abuse is limited by Firebase and reCAPTCHA.
- No account deletion or data export endpoint (the API role cannot delete profiles by design; a deletion workflow
  needs its own reviewed design).
- No ID-token revocation check (`checkRevoked`): it needs a service account. Tokens are short-lived (one hour).
- Language and alert preferences on the profile page remain "not available yet".
- `body-parser` and `qs` (Express dependencies) and `react-router` have open `npm audit` advisories that predate this
  milestone and are unrelated to Firebase; see `docs/security/DEPENDENCY_AUDIT.md`.

## 7. Manual check against a real Firebase project (not yet performed)

With the console configured and the stack running: open `/profile`, sign in with a test number and code, save a
profile, reload (still signed in), call `GET /api/v1/me` from a second browser profile with a different number (empty),
sign out. Record the result in the milestone report.
