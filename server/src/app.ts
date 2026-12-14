import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { LIMITS, type HealthResponse } from '@tinker/shared';
import type { Config } from './infrastructure/config/config.ts';
import { createJwtAuthenticator, createTokenAuthenticator, rejectAllAuthenticator, type Authenticator } from './infrastructure/auth/authenticator.ts';
import type { TokenVerifier } from './infrastructure/auth/verifier.ts';
import type { Pool } from './infrastructure/database/pool.ts';
import { createConcurrencyLimiter } from './infrastructure/http/concurrency-limiter.ts';
import { createRateLimiter, type RateLimiter } from './infrastructure/http/rate-limiter.ts';
import { createGeminiProvider } from './modules/ai/providers/gemini.ts';
import { createRepoReader } from './modules/github/repo-reader.ts';
import { createRoutedProvider } from './modules/ai/providers/router.ts';
import { disabledProvider } from './modules/ai/providers/fake.ts';
import type { InterpretationProvider } from './modules/ai/providers/types.ts';
import type { TestHooks } from './infrastructure/idempotency/mutation-requests.ts';
import { AppError, toErrorResponse } from './infrastructure/http/errors.ts';
import { registerDevEngineRoutes } from './modules/diagrams/http/dev-routes.ts';
import { registerApiRoutes } from './modules/diagrams/http/routes.ts';
import { createAiAccess, serverOnlyAccess, type AiAccess, type AiProviders, type KeyCheck } from './modules/ai-keys/ai-access.ts';
import { createSecretBox } from './infrastructure/crypto/secret-box.ts';
import { createGeminiLiveGateway } from './modules/voice/gemini-live.ts';
import { createGeminiSpeech, disabledSpeech, type SpeechProvider } from './modules/voice/speech-provider.ts';
import { disabledLiveGateway, type LiveGateway } from './modules/voice/live-gateway.ts';
import { registerVoiceRoutes } from './modules/voice/routes.ts';
import { createLocalAuthenticator, createLocalTokenAuthenticator } from './infrastructure/auth/local-user.ts';
import type { VoiceSessionLimits } from './modules/voice/voice-session.ts';
import { createDailyUsage, type DailyUsage } from './modules/usage/daily-usage.ts';

export interface BuildAppOptions {
  config: Config;
  /** Database pool. Without it protected routes answer 503 after authentication. */
  pool?: Pool;
  /** The local edition: one person, no sign-in. Turns on the checks that make that safe (local host names and known web pages only). */
  localUser?: boolean;
  /** Tests: verify bearer tokens with a throwaway key, so they can act as several people. Without this or `localUser`, routes answer 401. */
  verifier?: TokenVerifier;
  /** Override authentication entirely (tests). */
  authenticate?: Authenticator;
  rateLimiter?: RateLimiter;
  /** Override the AI provider (tests inject a deterministic fake). Defaults to Gemini when GEMINI_API_KEY is set, else disabled. */
  aiProvider?: InterpretationProvider;
  /** Override personal-key handling entirely (tests). */
  aiAccess?: AiAccess;
  /** Tests: how a submitted personal key is checked with the provider, and how a person's providers are built from it. */
  checkAiKey?: (apiKey: string) => Promise<KeyCheck>;
  buildUserProviders?: (apiKey: string) => Omit<AiProviders, 'source'>;
  /** Override the realtime voice gateway (tests inject a scripted fake). Defaults to Gemini Live when GEMINI_API_KEY is set. */
  liveGateway?: LiveGateway;
  /** Override text to speech (tests). Defaults to Gemini TTS when GEMINI_API_KEY is set. */
  speechProvider?: SpeechProvider;
  /** Tests: shorter timers and smaller quotas for voice sessions. */
  voiceLimits?: Partial<VoiceSessionLimits>;
  /** Override the daily allowance (tests). Defaults to the Postgres-backed counters with the configured limits. */
  usage?: DailyUsage;
  /** Override the AI rate limiter (tests). */
  aiRateLimiter?: RateLimiter;
  /** Test-only: fault injection into the commit path and a short lease. */
  hooks?: TestHooks;
  /** Tests disable logging. */
  logger?: boolean;
  /** Tests: capture log lines instead of writing them to stdout. */
  logStream?: { write(line: string): void };
}

const refusingUsage: DailyUsage = {
  consume: async () => {
    throw new AppError('SERVICE_UNAVAILABLE', 'The database is not configured.');
  },
  snapshot: async () => ({ resetsAt: new Date().toISOString(), ai: { used: 0, limit: 0 }, voice: { used: 0, limit: 0 } }),
};

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = options;
  const app = Fastify({
    bodyLimit: LIMITS.maxRequestBodyBytes,
    // One structured `request` line per API call (below) replaces Fastify's two default lines, which print the full URL with ids.
    disableRequestLogging: true,
    genReqId: (req) => {
      const supplied = req.headers['x-request-id'];
      return typeof supplied === 'string' && SAFE_REQUEST_ID.test(supplied) ? supplied : randomUUID();
    },
    logger:
      options.logger === false
        ? false
        : {
            level: config.logLevel,
            redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["idempotency-key"]'],
            ...(options.logStream ? { stream: options.logStream } : {}),
          },
  });

  // Body-less requests (DELETE, or any client that always sends Content-Type: application/json) must not be rejected
  // for an empty body. Everything else keeps Fastify's hardened parser (prototype-poisoning protection, 400 on bad JSON).
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (typeof body === 'string' && body.trim() === '') return done(null, undefined);
    return parseJson(request, body as string, done);
  });

  await app.register(cors, {
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['authorization', 'content-type', 'idempotency-key', 'x-request-id'],
    exposedHeaders: ['x-request-id', 'idempotent-replayed', 'retry-after'],
    maxAge: 600,
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    // API answers carry personal data: never let a browser or a shared cache keep them, and never let a browser guess a content type.
    reply.header('x-content-type-options', 'nosniff');
    if (request.url.startsWith('/v1/')) reply.header('cache-control', 'no-store');
    // Remember WHICH error code a failed API answer carried (conflict, rate limit, AI timeout...) for the request log below.
    if (reply.statusCode >= 400 && typeof payload === 'string' && payload.length < 4_096) {
      try {
        const code = (JSON.parse(payload) as { error?: { code?: unknown } }).error?.code;
        if (typeof code === 'string') request.errorCode = code;
      } catch {
        /* not JSON */
      }
    }
    return payload;
  });

  // One structured line per API request: route pattern (never the URL with ids), status, duration, and the error code.
  // `npm run log:report` turns these into latency percentiles, conflict and failure counts. No bodies, tokens or user text.
  app.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions?.url;
    if (!route || !route.startsWith('/v1/')) return;
    request.log.info({ msg: 'request', route, method: request.method, status: reply.statusCode, ms: Math.round(reply.elapsedTime * 10) / 10, ...(request.errorCode ? { code: request.errorCode } : {}) }, 'request');
  });

  app.setErrorHandler((error, request, reply) => {
    const { status, body } = toErrorResponse(error, request.id);
    if (body.error.code === 'RATE_LIMITED') {
      const seconds = (body.error.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds;
      if (seconds) reply.header('retry-after', String(seconds));
    }
    if (status >= 500) request.log.error({ err: error }, 'request failed');
    else request.log.info({ code: body.error.code }, 'request rejected');
    return reply.status(status).send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    const { status, body } = toErrorResponse(new AppError('NOT_FOUND', 'Route not found.'), request.id);
    return reply.status(status).send(body);
  });

  app.get('/health', async (): Promise<HealthResponse> => ({
    status: 'ok',
    service: 'tinker-api',
    time: new Date().toISOString(),
  }));

  // Readiness (separate from liveness, D10): can we reach the database?
  app.get('/health/ready', async () => {
    if (!options.pool) throw new AppError('SERVICE_UNAVAILABLE', 'The database is not configured.');
    try {
      await options.pool.query('SELECT 1');
    } catch {
      throw new AppError('SERVICE_UNAVAILABLE', 'The database is unreachable.');
    }
    return { status: 'ok' as const };
  });

  // Unauthenticated, stateless engine preview: development only, never in test or production.
  if (config.nodeEnv === 'development') await registerDevEngineRoutes(app);

  const local = options.localUser && options.pool ? options.pool : undefined;
  if (options.localUser) {
    // With no sign-in, these two checks keep other web pages out: a page on another site sends its own Origin, and a name that was
    // re-pointed at this machine sends its own Host.
    app.addHook('onRequest', async (request) => {
      const host = request.headers.host ?? '';
      const origin = request.headers.origin;
      if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) || (origin !== undefined && !config.corsOrigins.includes(origin))) {
        throw new AppError('FORBIDDEN', 'This app answers only on this computer.');
      }
    });
  }

  const authenticate =
    options.authenticate ??
    (local ? createLocalAuthenticator(local) : options.pool && options.verifier ? createJwtAuthenticator(options.pool, options.verifier) : rejectAllAuthenticator);
  // The operator's own providers (used in `server` and `user_or_server` modes) ...
  const smallModel = config.ai.apiKey ? createGeminiProvider({ apiKey: config.ai.apiKey, model: config.ai.model, thinkingLevel: config.ai.thinkingLevel }) : disabledProvider;
  const serverProvider =
    options.aiProvider ??
    (config.ai.apiKey && config.ai.largeModel && config.ai.largeModel !== config.ai.model
      ? createRoutedProvider({ small: smallModel, large: createGeminiProvider({ apiKey: config.ai.apiKey, model: config.ai.largeModel, thinkingLevel: config.ai.thinkingLevel }) })
      : smallModel);
  const serverSpeech = options.speechProvider ?? (config.ai.apiKey ? createGeminiSpeech({ apiKey: config.ai.apiKey, models: config.ai.ttsModels, voice: config.ai.ttsVoice }) : disabledSpeech);
  const serverLive = options.liveGateway ?? (config.ai.apiKey ? createGeminiLiveGateway({ apiKey: config.ai.apiKey, model: config.ai.liveModel }) : disabledLiveGateway);
  const server = { provider: serverProvider, live: serverLive, speech: serverSpeech, configured: serverProvider.available || serverLive.available || serverSpeech.available };
  // ... and, per person, their own key (stored encrypted) when the deployment asks people to bring one.
  const access =
    options.aiAccess ??
    (options.pool
      ? createAiAccess({
          pool: options.pool,
          mode: config.aiKeys.mode,
          secretBox: config.aiKeys.secret ? createSecretBox({ current: config.aiKeys.secret, previous: config.aiKeys.previousSecrets }) : undefined,
          server,
          models: { chat: config.ai.model, large: config.ai.largeModel, thinkingLevel: config.ai.thinkingLevel, live: config.ai.liveModel, tts: config.ai.ttsModels, ttsVoice: config.ai.ttsVoice },
          ...(options.checkAiKey ? { checkKey: options.checkAiKey } : {}),
          ...(options.buildUserProviders ? { build: options.buildUserProviders } : {}),
          log: (message, data) => app.log.warn(data, message),
        })
      : serverOnlyAccess(server));
  const ai = {
    access,
    deadlineMs: config.ai.deadlineMs,
    model: config.ai.model,
    repoReader: createRepoReader({ token: config.ai.githubToken }),
    limiter: options.aiRateLimiter ?? createRateLimiter({ limit: config.ai.ratePerMinute }),
    concurrency: createConcurrencyLimiter({ max: config.ai.maxConcurrent }),
    // Without a database there is nothing to count in: model features are off in that situation anyway (no authentication either).
    usage: options.usage ?? (options.pool ? createDailyUsage(options.pool, config.ai.dailyLimits) : refusingUsage),
  };
  const rateLimiter = options.rateLimiter ?? createRateLimiter({ limit: config.rateLimitPerMinute });
  await registerApiRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    authenticate,
    rateLimiter,
    ai,
    keyWriteLimiter: createRateLimiter({ limit: 5 }),
    ...(options.hooks ? { hooks: options.hooks } : {}),
  });

  await registerVoiceRoutes(app, {
    pool: options.pool,
    authenticate: local ? createLocalTokenAuthenticator(local) : options.pool && options.verifier ? createTokenAuthenticator(options.pool, options.verifier) : undefined,
    // There is no token to read an expiry from in the local edition: a voice session is bounded by its own maximum length.
    ...(local ? { tokenExpiry: () => Math.floor(Date.now() / 1000) + 86_400 } : {}),
    ai,
    liveFor: async (userId) => (await access.providersFor(userId)).live,
    rateLimiter,
    corsOrigins: config.corsOrigins,
    maxSessions: config.voice.maxSessions,
    limits: { maxSessionMs: config.voice.maxSessionMs, ...options.voiceLimits },
    ...(options.hooks ? { hooks: options.hooks } : {}),
  });

  return app;
}
