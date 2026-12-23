# Dependency security audit

> **Last audited:** 23 December 2026 (Milestone 13.3) with `npm audit` against the npm advisory database of that day.
> Earlier audit (14 October 2026) is summarised at the end. Nothing is suppressed or ignored; `npm audit fix` was **not** run.
> Every change below was a targeted update, and each app's full test suite and production build were re-run afterwards.

## Summary

| Package | Before (all / production deps) | After (all / production deps) |
|---|---|---|
| `apps/api` | 7 (2 critical, 1 high, 4 moderate) / **2** (1 high, 1 moderate) | **0 / 0** |
| `apps/web` | 11 (2 critical, 3 high, 6 moderate) / **2** (1 high, 1 moderate) | **0 / 0** |
| `database` | 9 (2 critical, 7 moderate) / 0 | 4 moderate (dev tooling only) / 0 |

## What was fixed, and how

### `apps/api` (production): body-parser and qs, via Express

| Package | Was | Now | Advisory | Why it mattered |
|---|---|---|---|---|
| `body-parser` | 2.3.0 (affected `>=2.0.0 <2.4.0`) | **2.4.0** | GHSA-27r3-jxmh-p828 | Denial of service via trailing bytes after a compressed request body. Express parses `PUT /api/v1/me` bodies with it. |
| `qs` | 6.16.0 (affected `<=6.16.0`) | **6.17.2** | GHSA-6pq8-jhm2-2vcw | `qs.stringify` with `arrayFormat: 'comma'` throws on a hostile array element. |

Both are **transitive dependencies of Express 5.3.0** (still the latest Express). The patched versions satisfy Express's own
version ranges, so the fix is `npm update body-parser qs`: a lockfile change only, no change to `package.json`, no major version.

### `apps/web` (production): React Router 6 to 7

| Package | Was | Now | Advisories (all fixed in 7.18.3 or later; no patched 6.x exists) |
|---|---|---|---|
| `react-router`, `react-router-dom` | 6.30.6 | **7.18.8** | GHSA-x8j4-g9rr-8j87 (ReDoS in `matchPath`/`matchRoutes`), GHSA-wrjc-x8rr-h8h6 (open redirect via backslash in `<Link>`/`useNavigate`), GHSA-7m2v-44vx-v55w (open redirect via tab character in `redirect()`), GHSA-337j-9hxr-rhxg (`deserializeErrors()` in SSR hydration) |

Compatibility, checked rather than assumed: React Router 7 supports React 19 and Node 20+ in the same *library* mode this app
already uses (`createBrowserRouter`, `RouterProvider`, `createMemoryRouter`, `Link`, `NavLink`, `Navigate`, `Outlet`,
`useSearchParams`, `useLocation`, `useRouteError`); all of those are re-exported by `react-router-dom@7`, which was kept as the import
path. The only code change: `RouterProvider` no longer takes the `future={{ v7_startTransition: true }}` flag (that behaviour is the
default in 7). React 19.3, Vite 8 and the Stitch-derived design are unchanged. Verified by: 428 web tests, `tsc`, ESLint, Prettier,
`vite build`, and a manual pass in a browser (sidebar and bottom-bar navigation, back/forward, not-found route, forecast page,
mobile width with no horizontal overflow).

### Development and build tooling (not shipped), all three packages

In-range updates (`npm update vite cross-spawn minimatch eslint @eslint/config-array`, plus `parse5 undici postcss-selector-parser semver jsdom` in the web app):

| Package | Was | Now | Advisory |
|---|---|---|---|
| `vite` | 8.3.4 | 8.4.5 | **critical**: network-exposed development server permits remote code execution (`>=8.3.0 <8.3.7`). Relevant because the Docker web container runs the Vite dev server. |
| `cross-spawn` | below 7.1.1 | patched | **critical** / high: command and argument injection on Windows (`<7.1.1`) |
| `eslint`, `@eslint/config-array`, `minimatch` | below the patched ranges | patched | moderate: ReDoS / escape issues in glob handling |
| `undici`, `parse5` (via `jsdom`, tests only) | 7.x < 7.30.1, 7.x < 8.1.1 | 7.30.5, 8.1.1 | high: assorted DoS and TLS-option issues in the test DOM environment |
| `postcss-selector-parser`, `semver` | below the patched ranges | patched | moderate: quadratic parsing / ReDoS |

The Tailwind-3 chain listed in the October audit (`braces`, `micromatch`, `chokidar`, `fast-glob`) is no longer reported by
`npm audit` for `apps/web`; which update or advisory change cleared it was not investigated.

## Residual risk

`database`: **4 moderate, development tooling only, production dependencies 0.**

| Package | Advisory | Why it is not fixed | Exposure |
|---|---|---|---|
| `drizzle-kit` (0.31.x) → `@esbuild-kit/core-utils`, `@esbuild-kit/esm-loader` → `esbuild` (`<=0.24.2`) | esbuild dev-server request issue (any website can send requests to the development server) | The only fix `npm audit` offers is `drizzle-kit@1.0.0-beta`, a pre-release that changes the migration tooling this project's migrations were generated with. Not worth the risk of changing migration generation. | `drizzle-kit` is run only by a developer (`db:generate`, `db:check`), never in production or CI services, and never starts esbuild's dev server. No code path exposes it to a network. |

**Recommended next action:** move to `drizzle-kit` 1.0 when it is released as stable and its generated SQL has been compared
with the existing migrations on a disposable database.

## Practices that keep this at zero

- Run `npm audit` in `apps/api`, `apps/web` and `database` before every release, and re-run both suites and `vite build` after
  any update. Prefer `npm update <package>` within the declared range to `npm audit fix`.
- Do not add a redirect-by-parameter feature (`?next=`) without validating the target: even patched, a router will follow what it is given.
- Keep `API_TRUST_PROXY` correct (see `docs/security/AUTHENTICATION.md`).

## Version-selection notes (compatibility, not vulnerabilities)

| Choice | Reason |
|---|---|
| TypeScript removed | Both apps were migrated to JavaScript; `typescript`, `typescript-eslint`, `tsx` and all `@types/*` packages are no longer dependencies |
| `jsdom` pinned to 29.1.1 (web) | `jsdom@30` requires Node >= 24.15; the project machine runs 24.13.1 |
| Express 5 | Current stable line; native async error propagation |
| `express-rate-limit` 8.7.6 (api) | Added in Milestone 13.3; peer range `express >= 4.11`, 0 advisories |
| `firebase` 13.5.1 (web), `firebase-admin` 14.7.0 (api) | Added in Milestone 13.1; 0 advisories |

## History

14 October 2026: `apps/api` 0 findings; `apps/web` 9 (React Router 6 runtime, Tailwind 3 chain dev-only), none fixed because
every fix was a major version change awaiting approval. Both are now resolved as described above.
