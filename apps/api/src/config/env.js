/**
 * Environment-based configuration with strict validation.
 *
 * Rules:
 *  - Validation errors name the VARIABLE and the rule, never the value
 *    (values may be credentials).
 *  - Empty strings are treated as "not set" (so `.env.example` placeholders are safe).
 *  - PostgreSQL and the intelligence service are OPTIONAL: the API must start without them.
 */

/** @typedef {'development' | 'test' | 'production'} NodeEnv */
/** @typedef {'silent' | 'error' | 'warn' | 'info' | 'debug'} LogLevel */

/**
 * Validated application configuration.
 *
 * @typedef {object} AppConfig
 * @property {NodeEnv} nodeEnv
 * @property {string} host Bind address.
 * @property {number} port Listening port (0 is allowed only when NODE_ENV=test).
 * @property {readonly string[]} corsOrigins Exact allowed browser origins (already expanded for
 *   loopback twins in non-production).
 * @property {string | null} databaseUrl PostgreSQL connection string of the least-privilege
 *   application role. Never log or return this value.
 * @property {DatabasePoolConfig} databasePool Bounds for the connection pool and its probe.
 * @property {string | null} mlServiceUrl Base URL of the FastAPI service without trailing slash.
 * @property {number} mlServiceTimeoutMs
 * @property {RateLimitConfig} rateLimit Per-client request limits (in-memory, per process).
 * @property {number} trustProxy Number of reverse proxies in front of the API whose `X-Forwarded-For` is trusted to
 *   identify the client (0 = none: the socket address is used and the header is ignored). Rate limits are keyed by
 *   client address, so this MUST match the deployment, or every farmer behind a proxy shares one limit.
 * @property {string | null} firebaseProjectId Firebase project whose ID tokens the API accepts, or null
 *   when sign-in is not configured (personal endpoints then answer 503 AUTH_UNAVAILABLE; public endpoints
 *   are unaffected). It is a public identifier, not a secret; no service-account key is needed to verify tokens.
 * @property {string | null} internalHealthToken Shared token required to access `/ready` and
 *   `/health/dependencies` (required when `NODE_ENV=production`). Never log or echo this value.
 * @property {CopilotConfig} copilot Server-side AI Copilot provider configuration (deterministic by default).
 * @property {string | null} sarvamApiKey Server-side Sarvam AI subscription key (Milestone 17), or null when voice
 *   services are not configured. Never log, echo, or expose to the browser.
 * @property {number} requestTimeoutMs
 * @property {string} bodyLimit JSON / urlencoded body size limit.
 * @property {LogLevel} logLevel
 */

/**
 * AI Copilot provider settings. `GROQ_API_KEY` is server-side only and never logged or returned.
 * `dailyTokenBudget` is process-local (resets at UTC midnight or on process restart).
 *
 * @typedef {object} CopilotConfig
 * @property {'deterministic' | 'groq'} provider
 * @property {string | null} groqApiKey
 * @property {string} groqModel
 * @property {number} groqTimeoutMs
 * @property {number} groqMaxCompletionTokens
 * @property {number} groqMaxToolRounds
 * @property {'low' | 'medium' | 'high'} groqReasoningEffort
 * @property {number} groqDailyTokenBudget
 */

/**
 * Connection pool and probe bounds (all in milliseconds except `max`).
 *
 * @typedef {object} DatabasePoolConfig
 * @property {number} max Maximum simultaneous connections.
 * @property {number} connectionTimeoutMs Longest wait to obtain/open a connection.
 * @property {number} idleTimeoutMs Idle connections are closed after this long.
 * @property {number} queryTimeoutMs Longest a single statement may run (client and server side).
 * @property {number} healthTimeoutMs Overall budget of one `/health/dependencies` database probe.
 */

/**
 * Requests allowed per client per window. Limits are deliberately generous: many farmers share one address behind
 * a mobile carrier's NAT, so they protect the service from floods, not from ordinary browsing.
 *
 * @typedef {object} RateLimitConfig
 * @property {boolean} enabled
 * @property {number} windowMs Window of the per-minute limits.
 * @property {number} public All `/api/v1` requests per client address.
 * @property {number} forecast Forecast requests (database plus intelligence service) per client address.
 * @property {number} copilot Copilot `/api/v1/copilot/ask` requests per client address.
 * @property {number} probes `/ready` and `/health/dependencies` per client address (liveness `/health` is never limited).
 * @property {number} profileIp `/api/v1/me` requests per client address, before authentication.
 * @property {number} profileRead `GET /api/v1/me` per signed-in farmer.
 * @property {number} profileWrite `PUT /api/v1/me` per signed-in farmer.
 * @property {number} authFailures Rejected sign-in tokens (401) per client address per `authFailureWindowMs`.
 * @property {number} authFailureWindowMs
 */

/** Raised when configuration is invalid. `issues` name variables and rules, never values. */
export class ConfigError extends Error {
  /** @param {readonly string[]} issues */
  constructor(issues) {
    super(`Invalid configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'ConfigError';
    /** @type {readonly string[]} */
    this.issues = issues;
  }
}
const NODE_ENVS = ['development', 'test', 'production'];
const LOG_LEVELS = ['silent', 'error', 'warn', 'info', 'debug'];

function read(env, key) {
  const value = env[key];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Guardrail, not authorisation (PostgreSQL enforces the real privileges): refuses obviously
 * privileged role names so a migration/admin URL is not pasted into the API by mistake.
 *
 * @param {string} username
 */
function isPrivilegedRole(username) {
  return /^postgres$|admin|migrator|superuser|^root$/i.test(username);
}

function readBool(env, key, fallback, issues) {
  const raw = read(env, key);
  if (raw === undefined) return fallback;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  issues.push(`${key} must be true or false.`);
  return fallback;
}

function readInt(env, key, fallback, min, max, issues) {
  const raw = read(env, key);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    issues.push(`${key} must be a whole number between ${min} and ${max}.`);
    return fallback;
  }
  const value = Number(raw);
  if (value < min || value > max) {
    issues.push(`${key} must be between ${min} and ${max}.`);
    return fallback;
  }
  return value;
}
/** Returns the canonical origin if `value` is a bare http(s) origin, otherwise null. */
export function parseOrigin(value) {
  if (value === '*') return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  const hasExtra = (url.pathname !== '/' && url.pathname !== '') || url.search !== '' || url.hash;
  if (hasExtra) return null;
  return url.origin;
}
/**
 * In non-production, `http://localhost:5173` also allows `http://127.0.0.1:5173` (and vice versa),
 * because both are used for local development. Nothing else is added.
 */
export function expandLoopbackOrigins(origins) {
  const result = new Set(origins);
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.hostname === 'localhost') {
      url.hostname = '127.0.0.1';
      result.add(url.origin);
    } else if (url.hostname === '127.0.0.1') {
      url.hostname = 'localhost';
      result.add(url.origin);
    }
  }
  return [...result];
}

function parseHttpBaseUrl(raw, key, issues) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    issues.push(`${key} must be a valid http(s) URL.`);
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    issues.push(`${key} must use http or https.`);
    return null;
  }
  if (url.username !== '' || url.password !== '') {
    issues.push(`${key} must not contain embedded credentials.`);
    return null;
  }
  return raw.replace(/\/+$/, '');
}

/**
 * Reads and validates the process environment.
 *
 * @param {Record<string, string | undefined>} [env] Defaults to `process.env`.
 * @returns {AppConfig}
 * @throws {ConfigError} Listing every invalid variable (names and rules only, never values).
 */
export function loadConfig(env = process.env) {
  /** @type {string[]} */
  const issues = [];
  // NODE_ENV
  const rawNodeEnv = read(env, 'NODE_ENV') ?? 'development';
  /** @type {NodeEnv} */
  let nodeEnv = 'development';
  if (NODE_ENVS.includes(rawNodeEnv)) {
    nodeEnv = /** @type {NodeEnv} */ (rawNodeEnv);
  } else {
    issues.push(`NODE_ENV must be one of: ${NODE_ENVS.join(', ')}.`);
  }
  const isProduction = nodeEnv === 'production';
  // Network
  const host = read(env, 'API_HOST') ?? '127.0.0.1';
  if (!/^[A-Za-z0-9.:\-_]+$/.test(host)) issues.push('API_HOST contains invalid characters.');
  const port = readInt(env, 'API_PORT', 4000, nodeEnv === 'test' ? 0 : 1, 65535, issues);
  // CORS
  const rawOrigins = read(env, 'API_CORS_ORIGINS');
  let corsOrigins = [];
  if (rawOrigins === undefined) {
    if (isProduction) {
      issues.push('API_CORS_ORIGINS is required when NODE_ENV=production.');
    } else {
      corsOrigins = ['http://localhost:5173'];
    }
  } else {
    const parsed = [];
    for (const [index, item] of rawOrigins
      .split(',')
      .map((s) => s.trim())
      .entries()) {
      if (item === '') continue;
      const origin = parseOrigin(item);
      if (origin === null) {
        issues.push(
          `API_CORS_ORIGINS entry #${index + 1} must be an http(s) origin (scheme://host[:port], no path, no wildcard).`,
        );
      } else if (isProduction && !origin.startsWith('https://')) {
        issues.push(
          `API_CORS_ORIGINS entry #${index + 1} must use https:// when NODE_ENV=production.`,
        );
      } else {
        parsed.push(origin);
      }
    }
    if (parsed.length === 0 && issues.every((i) => !i.startsWith('API_CORS_ORIGINS'))) {
      issues.push('API_CORS_ORIGINS must list at least one origin.');
    }
    corsOrigins = parsed;
  }
  if (!isProduction) corsOrigins = expandLoopbackOrigins(corsOrigins);
  // Optional dependencies
  let databaseUrl = null;
  const rawDb = read(env, 'DATABASE_URL');
  if (rawDb !== undefined) {
    try {
      const url = new URL(rawDb);
      if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
        issues.push('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
      } else if (isPrivilegedRole(safeDecode(url.username))) {
        // The API must use the least-privilege application role, never admin/migrator/superuser.
        issues.push(
          'DATABASE_URL must use the application role, not an administrative, migration or superuser role.',
        );
      } else {
        databaseUrl = rawDb;
      }
    } catch {
      issues.push('DATABASE_URL must be a valid postgres:// URL.');
    }
  }
  if (rawDb === undefined && isProduction) {
    issues.push('DATABASE_URL is required when NODE_ENV=production.');
  }
  const databasePool = {
    max: readInt(env, 'DB_POOL_MAX', 5, 1, 20, issues),
    connectionTimeoutMs: readInt(env, 'DB_CONNECTION_TIMEOUT_MS', 3000, 100, 30000, issues),
    idleTimeoutMs: readInt(env, 'DB_IDLE_TIMEOUT_MS', 30000, 1000, 600000, issues),
    queryTimeoutMs: readInt(env, 'DB_QUERY_TIMEOUT_MS', 5000, 100, 60000, issues),
    healthTimeoutMs: readInt(env, 'DB_HEALTH_TIMEOUT_MS', 2000, 100, 30000, issues),
  };
  let mlServiceUrl = null;
  const rawMl = read(env, 'ML_SERVICE_URL');
  if (rawMl !== undefined) mlServiceUrl = parseHttpBaseUrl(rawMl, 'ML_SERVICE_URL', issues);
  else if (isProduction) issues.push('ML_SERVICE_URL is required when NODE_ENV=production.');
  const mlServiceTimeoutMs = readInt(env, 'ML_SERVICE_TIMEOUT_MS', 5000, 100, 60000, issues);
  const rateLimitEnabled = readBool(env, 'RATE_LIMIT_ENABLED', true, issues);
  if (!rateLimitEnabled && isProduction) {
    issues.push('RATE_LIMIT_ENABLED=false is not allowed when NODE_ENV=production.');
  }
  const rateLimit = {
    enabled: rateLimitEnabled,
    windowMs: 60_000,
    public: readInt(env, 'RATE_LIMIT_PUBLIC_PER_MINUTE', 300, 10, 100000, issues),
    forecast: readInt(env, 'RATE_LIMIT_FORECAST_PER_MINUTE', 60, 5, 100000, issues),
    copilot: readInt(env, 'RATE_LIMIT_COPILOT_PER_MINUTE', 30, 5, 100000, issues),
    probes: readInt(env, 'RATE_LIMIT_PROBES_PER_MINUTE', 120, 10, 100000, issues),
    profileIp: readInt(env, 'RATE_LIMIT_PROFILE_IP_PER_MINUTE', 120, 10, 100000, issues),
    profileRead: readInt(env, 'RATE_LIMIT_PROFILE_READ_PER_MINUTE', 120, 10, 100000, issues),
    profileWrite: readInt(env, 'RATE_LIMIT_PROFILE_WRITE_PER_MINUTE', 20, 5, 100000, issues),
    authFailures: readInt(env, 'RATE_LIMIT_AUTH_FAILURES_PER_10_MIN', 60, 5, 100000, issues),
    authFailureWindowMs: 600_000,
  };
  const rawTrustProxy = read(env, 'API_TRUST_PROXY');
  if (rawTrustProxy === undefined && isProduction) {
    issues.push('API_TRUST_PROXY must be explicitly configured (0-3) when NODE_ENV=production.');
  }
  const trustProxy = readInt(env, 'API_TRUST_PROXY', 0, 0, 3, issues);
  let firebaseProjectId = null;
  const rawProject = read(env, 'FIREBASE_PROJECT_ID');
  if (rawProject !== undefined) {
    if (/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(rawProject)) firebaseProjectId = rawProject;
    else
      issues.push(
        'FIREBASE_PROJECT_ID must be a Firebase project id (6-30 lower-case letters, digits, hyphens).',
      );
  } else if (isProduction) {
    issues.push('FIREBASE_PROJECT_ID is required when NODE_ENV=production.');
  }
  let internalHealthToken = null;
  const rawInternalToken = read(env, 'INTERNAL_HEALTH_TOKEN');
  if (rawInternalToken !== undefined) {
    if (rawInternalToken.length < 24) {
      issues.push('INTERNAL_HEALTH_TOKEN must be at least 24 characters long.');
    } else {
      internalHealthToken = rawInternalToken;
    }
  } else if (isProduction) {
    issues.push(
      'INTERNAL_HEALTH_TOKEN is required when NODE_ENV=production to restrict /ready and /health/dependencies.',
    );
  }
  const requestTimeoutMs = readInt(env, 'API_REQUEST_TIMEOUT_MS', 15000, 1000, 120000, issues);
  // AI Copilot provider (deterministic by default; Groq Cloud is opt-in server-side only)
  const rawCopilotProvider = read(env, 'COPILOT_PROVIDER') ?? 'deterministic';
  /** @type {'deterministic' | 'groq'} */
  let copilotProvider = 'deterministic';
  if (rawCopilotProvider === 'deterministic' || rawCopilotProvider === 'groq') {
    copilotProvider = rawCopilotProvider;
  } else {
    issues.push('COPILOT_PROVIDER must be one of: deterministic, groq.');
  }
  const rawGroqKey = read(env, 'GROQ_API_KEY');
  const groqApiKey = rawGroqKey ?? null;
  const rawGroqModel = read(env, 'GROQ_MODEL') ?? 'openai/gpt-oss-120b';
  let groqModel = 'openai/gpt-oss-120b';
  if (/^[A-Za-z0-9._\-/]{3,80}$/.test(rawGroqModel)) {
    groqModel = rawGroqModel;
  } else {
    issues.push('GROQ_MODEL must be a valid model identifier (3-80 safe characters).');
  }
  const rawEffort = read(env, 'GROQ_REASONING_EFFORT') ?? 'low';
  /** @type {'low' | 'medium' | 'high'} */
  let groqReasoningEffort = 'low';
  if (rawEffort === 'low' || rawEffort === 'medium' || rawEffort === 'high') {
    groqReasoningEffort = rawEffort;
  } else {
    issues.push('GROQ_REASONING_EFFORT must be one of: low, medium, high.');
  }
  /** @type {CopilotConfig} */
  const copilot = {
    provider: copilotProvider,
    groqApiKey,
    groqModel,
    groqTimeoutMs: readInt(env, 'GROQ_TIMEOUT_MS', 8000, 500, 30000, issues),
    groqMaxCompletionTokens: readInt(env, 'GROQ_MAX_COMPLETION_TOKENS', 500, 64, 2048, issues),
    groqMaxToolRounds: readInt(env, 'GROQ_MAX_TOOL_ROUNDS', 2, 1, 3, issues),
    groqReasoningEffort,
    groqDailyTokenBudget: readInt(env, 'GROQ_DAILY_TOKEN_BUDGET', 150000, 1000, 10000000, issues),
  };
  const sarvamApiKey = read(env, 'SARVAM_API_KEY') ?? null;
  // Logging
  const rawLevel = read(env, 'LOG_LEVEL') ?? (nodeEnv === 'test' ? 'silent' : 'info');
  /** @type {LogLevel} */
  let logLevel = 'info';
  if (LOG_LEVELS.includes(rawLevel)) {
    logLevel = /** @type {LogLevel} */ (rawLevel);
  } else {
    issues.push(`LOG_LEVEL must be one of: ${LOG_LEVELS.join(', ')}.`);
  }
  if (issues.length > 0) throw new ConfigError(issues);
  return {
    nodeEnv,
    host,
    port,
    corsOrigins,
    databaseUrl,
    databasePool,
    mlServiceUrl,
    mlServiceTimeoutMs,
    rateLimit,
    trustProxy,
    firebaseProjectId,
    internalHealthToken,
    copilot,
    sarvamApiKey,
    requestTimeoutMs,
    bodyLimit: '100kb',
    logLevel,
  };
}
