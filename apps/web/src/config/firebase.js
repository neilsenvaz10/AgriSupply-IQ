/**
 * Firebase web configuration for sign-in (Milestone 13.1).
 *
 * These values are PUBLIC identifiers by design (they ship in every Firebase web app), not secrets. They are
 * read from `VITE_*` variables in a git-ignored `.env.local`; nothing is hard-coded and nothing secret belongs here
 * (service-account keys are never used by the browser and never go into a `VITE_*` variable).
 *
 * Without a complete configuration sign-in is reported as unavailable and the public pages work exactly as before.
 */

/**
 * @typedef {object} FirebaseWebConfig
 * @property {string} apiKey
 * @property {string} authDomain
 * @property {string} projectId
 * @property {string} [appId]
 */

/**
 * @typedef {object} EnvLike
 * @property {string} [VITE_FIREBASE_API_KEY]
 * @property {string} [VITE_FIREBASE_AUTH_DOMAIN]
 * @property {string} [VITE_FIREBASE_PROJECT_ID]
 * @property {string} [VITE_FIREBASE_APP_ID]
 */

const REQUIRED = /** @type {const} */ ([
  ['apiKey', 'VITE_FIREBASE_API_KEY'],
  ['authDomain', 'VITE_FIREBASE_AUTH_DOMAIN'],
  ['projectId', 'VITE_FIREBASE_PROJECT_ID'],
]);

/**
 * @param {Record<string, any>} [env] Defaults to Vite's `import.meta.env`; see `EnvLike` for the names read.
 * @returns {{ config: FirebaseWebConfig | null, missing: string[] }} The names (never values) of what is missing.
 */
export function readFirebaseConfig(env = import.meta.env) {
  /** @type {Record<string, string>} */
  const found = {};
  const missing = [];
  for (const [key, variable] of REQUIRED) {
    const value = String(env[variable] ?? '').trim();
    if (value === '') missing.push(variable);
    else found[key] = value;
  }
  if (missing.length > 0) return { config: null, missing };
  const appId = String(env.VITE_FIREBASE_APP_ID ?? '').trim();
  return {
    config: {
      apiKey: /** @type {string} */ (found['apiKey']),
      authDomain: /** @type {string} */ (found['authDomain']),
      projectId: /** @type {string} */ (found['projectId']),
      ...(appId === '' ? {} : { appId }),
    },
    missing: [],
  };
}
