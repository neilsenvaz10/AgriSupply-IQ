import { describe, expect, it } from 'vitest';
import { ConfigError, expandLoopbackOrigins, loadConfig, parseOrigin } from './env.js';

/**
 * @param {Record<string, string>} env
 * @returns {readonly string[]}
 */
function issuesFor(env) {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  return [];
}

const VALID_PROD_ENV = {
  NODE_ENV: 'production',
  API_CORS_ORIGINS: 'https://app.example.org, https://admin.example.org/',
  API_TRUST_PROXY: '1',
  DATABASE_URL: 'postgresql://fasalytics_app:placeholder@db:5432/app?sslmode=require',
  ML_SERVICE_URL: 'http://ml:8000/',
  FIREBASE_PROJECT_ID: 'fasalytics-prod-1',
  INTERNAL_HEALTH_TOKEN: 'unit-test-internal-probe-token-012345',
};

describe('loadConfig', () => {
  it('applies safe defaults and does not require any dependency', () => {
    const config = loadConfig({});
    expect(config).toMatchObject({
      nodeEnv: 'development',
      host: '127.0.0.1',
      port: 4000,
      databaseUrl: null,
      mlServiceUrl: null,
      mlServiceTimeoutMs: 5000,
    });
    expect(config.corsOrigins).toEqual(
      expect.arrayContaining(['http://localhost:5173', 'http://127.0.0.1:5173']),
    );
  });
  it('treats empty strings (as in .env.example) as unset', () => {
    const config = loadConfig({ DATABASE_URL: '', ML_SERVICE_URL: '   ', API_PORT: '' });
    expect(config.databaseUrl).toBeNull();
    expect(config.mlServiceUrl).toBeNull();
    expect(config.port).toBe(4000);
  });
  it('reads and normalises a full valid configuration', () => {
    const config = loadConfig({
      ...VALID_PROD_ENV,
      API_PORT: '8080',
      API_HOST: '0.0.0.0',
      ML_SERVICE_TIMEOUT_MS: '2500',
    });
    expect(config).toMatchObject({
      nodeEnv: 'production',
      port: 8080,
      host: '0.0.0.0',
      trustProxy: 1,
      mlServiceUrl: 'http://ml:8000',
      mlServiceTimeoutMs: 2500,
      firebaseProjectId: 'fasalytics-prod-1',
      internalHealthToken: VALID_PROD_ENV.INTERNAL_HEALTH_TOKEN,
    });
    expect(config.corsOrigins).toEqual(['https://app.example.org', 'https://admin.example.org']);
  });
  it.each([['0'], ['65536'], ['abc'], ['-1'], ['40.5']])('rejects API_PORT=%s', (value) => {
    expect(issuesFor({ API_PORT: value }).join(' ')).toMatch(/API_PORT/);
  });
  it.each([['99'], ['60001'], ['soon']])('rejects ML_SERVICE_TIMEOUT_MS=%s', (value) => {
    expect(issuesFor({ ML_SERVICE_TIMEOUT_MS: value }).join(' ')).toMatch(/ML_SERVICE_TIMEOUT_MS/);
  });
  it.each([['999'], ['120001']])('rejects API_REQUEST_TIMEOUT_MS=%s', (value) => {
    expect(issuesFor({ API_REQUEST_TIMEOUT_MS: value }).join(' ')).toMatch(
      /API_REQUEST_TIMEOUT_MS/,
    );
  });
  it.each([
    ['*'],
    ['http://localhost:5173/app'],
    ['ftp://example.org'],
    ['localhost:5173'],
    ['http://user:pw@example.org'],
  ])('rejects API_CORS_ORIGINS entry %s', (value) => {
    expect(issuesFor({ API_CORS_ORIGINS: value }).join(' ')).toMatch(/API_CORS_ORIGINS/);
  });
  it('requires explicit HTTPS CORS origins, dependencies, trust proxy, Firebase id, and probe token in production', () => {
    const issues = issuesFor({ NODE_ENV: 'production' }).join(' ');
    expect(issues).toMatch(/API_CORS_ORIGINS is required/);
    expect(issues).toMatch(/DATABASE_URL is required/);
    expect(issues).toMatch(/ML_SERVICE_URL is required/);
    expect(issues).toMatch(/API_TRUST_PROXY must be explicitly configured/);
    expect(issues).toMatch(/FIREBASE_PROJECT_ID is required/);
    expect(issues).toMatch(/INTERNAL_HEALTH_TOKEN is required/);
  });
  it('rejects non-HTTPS CORS origins in production', () => {
    const issues = issuesFor({
      ...VALID_PROD_ENV,
      API_CORS_ORIGINS: 'http://localhost:5173',
    });
    expect(issues.join(' ')).toMatch(/must use https:\/\/ when NODE_ENV=production/);
  });
  it('rejects short INTERNAL_HEALTH_TOKEN without echoing its value', () => {
    const shortSecret = 'too-short-secret';
    const issues = issuesFor({
      ...VALID_PROD_ENV,
      INTERNAL_HEALTH_TOKEN: shortSecret,
    });
    expect(issues.join(' ')).toMatch(/INTERNAL_HEALTH_TOKEN must be at least 24 characters/);
    expect(issues.join(' ')).not.toContain(shortSecret);
  });
  it('does not add loopback twins in production', () => {
    const config = loadConfig({
      ...VALID_PROD_ENV,
      API_CORS_ORIGINS: 'https://localhost:5173',
    });
    expect(config.corsOrigins).toEqual(['https://localhost:5173']);
  });
  it('rejects wrong-scheme or credential-bearing dependency URLs', () => {
    expect(issuesFor({ DATABASE_URL: 'mysql://u:p@h/db' }).join(' ')).toMatch(/DATABASE_URL/);
    expect(issuesFor({ DATABASE_URL: 'not a url' }).join(' ')).toMatch(/DATABASE_URL/);
    expect(issuesFor({ ML_SERVICE_URL: 'ftp://ml' }).join(' ')).toMatch(/ML_SERVICE_URL/);
    expect(issuesFor({ ML_SERVICE_URL: 'http://u:p@ml:8000' }).join(' ')).toMatch(
      /ML_SERVICE_URL must not contain embedded credentials/,
    );
  });
  it('rejects an unknown NODE_ENV and LOG_LEVEL', () => {
    expect(issuesFor({ NODE_ENV: 'staging' }).join(' ')).toMatch(/NODE_ENV/);
    expect(issuesFor({ LOG_LEVEL: 'loud' }).join(' ')).toMatch(/LOG_LEVEL/);
  });
  it('reports every problem at once and never echoes secret values', () => {
    const secret = 'SuperSecretPassw0rd';
    let message = '';
    try {
      loadConfig({
        API_PORT: 'nope',
        DATABASE_URL: `mysql://admin:${secret}@db/app`,
        ML_SERVICE_URL: `http://admin:${secret}@ml`,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const configError = /** @type {ConfigError} */ (error);
      message = configError.message;
      expect(configError.issues.length).toBeGreaterThanOrEqual(3);
    }
    expect(message).not.toBe('');
    expect(message).not.toContain(secret);
    expect(message).not.toContain('admin');
  });
});

describe('parseOrigin / expandLoopbackOrigins', () => {
  it('accepts bare origins only', () => {
    expect(parseOrigin('https://example.org:8443')).toBe('https://example.org:8443');
    expect(parseOrigin('https://example.org/')).toBe('https://example.org');
    expect(parseOrigin('https://example.org/x')).toBeNull();
    expect(parseOrigin('*')).toBeNull();
  });
  it('adds only the loopback twin of a loopback origin', () => {
    expect(expandLoopbackOrigins(['http://localhost:5173']).sort()).toEqual([
      'http://127.0.0.1:5173',
      'http://localhost:5173',
    ]);
    expect(expandLoopbackOrigins(['https://app.example.org'])).toEqual(['https://app.example.org']);
  });
});

describe('FIREBASE_PROJECT_ID (Milestone 13.1)', () => {
  it('is optional: without it sign-in is simply not configured', () => {
    expect(loadConfig({}).firebaseProjectId).toBeNull();
    expect(loadConfig({ FIREBASE_PROJECT_ID: '  ' }).firebaseProjectId).toBeNull();
  });
  it('accepts a Firebase project id', () => {
    expect(loadConfig({ FIREBASE_PROJECT_ID: 'fasalytics-prod-1' }).firebaseProjectId).toBe(
      'fasalytics-prod-1',
    );
  });
  it.each(['Has Spaces', 'UPPER-case', 'ab', '-leading', 'trailing-', 'x'.repeat(31), 'a_b_c_d_e'])(
    'rejects "%s" naming the variable but not the value',
    (value) => {
      const issues = issuesFor({ FIREBASE_PROJECT_ID: value });
      expect(issues.some((i) => i.startsWith('FIREBASE_PROJECT_ID'))).toBe(true);
      expect(issues.join(' ')).not.toContain(value);
    },
  );
});

describe('rate limits and proxy trust (Milestone 13.3)', () => {
  it('defaults to generous, enabled limits and no trusted proxy', () => {
    const config = loadConfig({});
    expect(config.rateLimit).toMatchObject({
      enabled: true,
      windowMs: 60_000,
      public: 300,
      forecast: 60,
      profileWrite: 20,
      profileRead: 120,
      authFailures: 60,
    });
    expect(config.trustProxy).toBe(0);
  });

  it('reads overrides', () => {
    const config = loadConfig({
      RATE_LIMIT_PUBLIC_PER_MINUTE: '1000',
      RATE_LIMIT_FORECAST_PER_MINUTE: '120',
      RATE_LIMIT_PROFILE_WRITE_PER_MINUTE: '40',
      API_TRUST_PROXY: '1',
    });
    expect(config.rateLimit).toMatchObject({ public: 1000, forecast: 120, profileWrite: 40 });
    expect(config.trustProxy).toBe(1);
  });

  it.each([
    ['RATE_LIMIT_PUBLIC_PER_MINUTE', '0'],
    ['RATE_LIMIT_PUBLIC_PER_MINUTE', '3'],
    ['RATE_LIMIT_FORECAST_PER_MINUTE', 'many'],
    ['RATE_LIMIT_PROFILE_WRITE_PER_MINUTE', '-1'],
    ['API_TRUST_PROXY', '4'],
    ['API_TRUST_PROXY', 'true'],
    ['RATE_LIMIT_ENABLED', 'maybe'],
  ])('rejects %s=%s, naming the variable and not the value', (name, value) => {
    const issues = issuesFor({ [name]: value });
    expect(issues.some((i) => i.startsWith(name))).toBe(true);
    expect(issues.join(' ')).not.toContain(`=${value}`);
  });

  it('may be switched off in development and test, never in production', () => {
    expect(loadConfig({ RATE_LIMIT_ENABLED: 'false' }).rateLimit.enabled).toBe(false);
    const issues = issuesFor({
      ...VALID_PROD_ENV,
      RATE_LIMIT_ENABLED: 'false',
    });
    expect(issues).toContain('RATE_LIMIT_ENABLED=false is not allowed when NODE_ENV=production.');
  });

  it('defaults copilot to deterministic mode and validates Groq Cloud settings', () => {
    const defaults = loadConfig({});
    expect(defaults.copilot).toEqual({
      provider: 'deterministic',
      groqApiKey: null,
      groqModel: 'openai/gpt-oss-120b',
      groqTimeoutMs: 8000,
      groqMaxCompletionTokens: 500,
      groqMaxToolRounds: 2,
      groqReasoningEffort: 'low',
      groqDailyTokenBudget: 150000,
    });
    expect(
      loadConfig({
        COPILOT_PROVIDER: 'groq',
        GROQ_MODEL: 'openai/gpt-oss-20b',
        GROQ_REASONING_EFFORT: 'medium',
        GROQ_TIMEOUT_MS: '6000',
        GROQ_MAX_COMPLETION_TOKENS: '400',
        GROQ_MAX_TOOL_ROUNDS: '3',
        GROQ_DAILY_TOKEN_BUDGET: '50000',
      }).copilot,
    ).toMatchObject({
      provider: 'groq',
      groqModel: 'openai/gpt-oss-20b',
      groqReasoningEffort: 'medium',
      groqTimeoutMs: 6000,
      groqMaxCompletionTokens: 400,
      groqMaxToolRounds: 3,
      groqDailyTokenBudget: 50000,
    });
    expect(issuesFor({ COPILOT_PROVIDER: 'grok' }).join(' ')).toMatch(/COPILOT_PROVIDER/);
    expect(issuesFor({ GROQ_MODEL: 'bad model name!' }).join(' ')).toMatch(/GROQ_MODEL/);
    expect(issuesFor({ GROQ_REASONING_EFFORT: 'extreme' }).join(' ')).toMatch(
      /GROQ_REASONING_EFFORT/,
    );
    expect(issuesFor({ GROQ_TIMEOUT_MS: '100' }).join(' ')).toMatch(/GROQ_TIMEOUT_MS/);
    expect(issuesFor({ GROQ_MAX_COMPLETION_TOKENS: '10' }).join(' ')).toMatch(
      /GROQ_MAX_COMPLETION_TOKENS/,
    );
    expect(issuesFor({ GROQ_MAX_TOOL_ROUNDS: '5' }).join(' ')).toMatch(/GROQ_MAX_TOOL_ROUNDS/);
  });

  it('treats SARVAM_API_KEY as an optional server-side secret', () => {
    expect(loadConfig({}).sarvamApiKey).toBeNull();
    expect(loadConfig({ SARVAM_API_KEY: '   ' }).sarvamApiKey).toBeNull();
    expect(loadConfig({ SARVAM_API_KEY: ' test-placeholder ' }).sarvamApiKey).toBe(
      'test-placeholder',
    );
  });
});
