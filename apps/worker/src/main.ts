import { MockPushProvider, type MockScenario } from '@pulse/shared';
import { config as loadEnv } from 'dotenv';
import { EngineRuntime } from './engine.js';

export { EngineRuntime } from './engine.js';

export function createMockProviders() {
  return {
    fcm: new MockPushProvider('fcm'),
    webPush: new MockPushProvider('web_push'),
  } as const;
}

const mockScenarios: readonly MockScenario[] = [
  'success',
  'delivered',
  'invalid_token',
  'throttled',
  'timeout',
  'unavailable',
  'permanent_payload_error',
];

function mockScenario(value: string | undefined): MockScenario {
  const scenario = value ?? 'success';
  if (!mockScenarios.includes(scenario as MockScenario))
    throw new Error('MOCK_PROVIDER_DEFAULT_SCENARIO is invalid.');
  return scenario as MockScenario;
}

export function createRuntime(environment: NodeJS.ProcessEnv = process.env): EngineRuntime {
  const databaseUrl = environment.DATABASE_URL;
  const redisUrl = environment.REDIS_URL;
  if (!databaseUrl || !redisUrl) throw new Error('DATABASE_URL and REDIS_URL are required.');
  if (
    environment.NODE_ENV === 'production' &&
    environment.PUSH_PROVIDER_MODE === 'mock' &&
    environment.ALLOW_PRODUCTION_MOCK_PROVIDER !== 'true'
  )
    throw new Error('Mock providers are disabled in production.');
  const retryBackoffMs = (environment.NOTIFICATION_RETRY_BACKOFF_MS ?? '0,5000,30000,120000,600000')
    .split(',')
    .map(Number);
  if (retryBackoffMs.some((value) => !Number.isInteger(value) || value < 0))
    throw new Error('NOTIFICATION_RETRY_BACKOFF_MS must be comma-separated milliseconds.');
  const mockScenarioDefault = mockScenario(environment.MOCK_PROVIDER_DEFAULT_SCENARIO);
  return new EngineRuntime({
    databaseUrl,
    redisUrl,
    batchSize: Number(environment.NOTIFICATION_BATCH_SIZE ?? 500),
    maxAttempts: Number(environment.NOTIFICATION_MAX_ATTEMPTS ?? 5),
    retryBackoffMs,
    resolveConcurrency: Number(environment.NOTIFICATION_RESOLVE_CONCURRENCY ?? 4),
    deliveryConcurrency: Number(environment.NOTIFICATION_DELIVERY_CONCURRENCY ?? 8),
    circuitFailurePercent: Number(environment.PROVIDER_CIRCUIT_FAILURE_PERCENT ?? 50),
    circuitMinSamples: Number(environment.PROVIDER_CIRCUIT_MIN_SAMPLES ?? 100),
    circuitConsecutiveFailures: Number(environment.PROVIDER_CIRCUIT_CONSECUTIVE_FAILURES ?? 20),
    mockScenarioDefault,
    recipientVariancePercent: Number(environment.NOTIFICATION_RECIPIENT_VARIANCE_PERCENT ?? 2),
    recipientVarianceAbsolute: Number(environment.NOTIFICATION_RECIPIENT_VARIANCE_ABSOLUTE ?? 1000),
  });
}

loadEnv({ quiet: true });
if (process.env.NODE_ENV !== 'test') {
  const runtime = createRuntime();
  runtime.start();
  const outboxTimer = setInterval(() => void runtime.outbox.publish(), 1000);
  const schedulerTimer = setInterval(
    () => void runtime.scheduler.enqueueDue(),
    Number(process.env.NOTIFICATION_SCHEDULER_INTERVAL_MS ?? 60_000),
  );
  const shutdown = async () => {
    clearInterval(outboxTimer);
    clearInterval(schedulerTimer);
    await runtime.close();
  };
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
}
