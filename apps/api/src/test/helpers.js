/**
 * A valid configuration for tests; override only what a test cares about.
 *
 * @param {Partial<import('../config/env.js').AppConfig>} [overrides]
 * @returns {import('../config/env.js').AppConfig}
 */
export function testConfig(overrides = {}) {
  return {
    nodeEnv: 'test',
    host: '127.0.0.1',
    port: 0,
    corsOrigins: ['http://localhost:5173', 'http://127.0.0.1:5173'],
    databaseUrl: null,
    databasePool: {
      max: 2,
      connectionTimeoutMs: 500,
      idleTimeoutMs: 5000,
      queryTimeoutMs: 1000,
      healthTimeoutMs: 800,
    },
    mlServiceUrl: null,
    mlServiceTimeoutMs: 1000,
    rateLimit: {
      enabled: true,
      windowMs: 60_000,
      public: 100000,
      forecast: 100000,
      copilot: 100000,
      probes: 100000,
      profileIp: 100000,
      profileRead: 100000,
      profileWrite: 100000,
      authFailures: 100000,
      authFailureWindowMs: 600_000,
    },
    trustProxy: 0,
    firebaseProjectId: null,
    internalHealthToken: null,
    copilot: {
      provider: 'deterministic',
      groqApiKey: null,
      groqModel: 'openai/gpt-oss-120b',
      groqTimeoutMs: 8000,
      groqMaxCompletionTokens: 500,
      groqMaxToolRounds: 2,
      groqReasoningEffort: 'low',
      groqDailyTokenBudget: 150000,
    },
    sarvamApiKey: null,
    requestTimeoutMs: 15000,
    bodyLimit: '100kb',
    logLevel: 'silent',
    ...overrides,
  };
}

/**
 * @param {number} [status]
 * @param {unknown} [body]
 * @returns {Response}
 */
export function okResponse(
  status = 200,
  body = { status: 'ok', service: 'fasalytics-intelligence', version: '0.1.0' },
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
