import { MockPushProvider } from '@pulse/shared';
import { config as loadEnv } from 'dotenv';
import { EngineRuntime } from './engine.js';

export { EngineRuntime } from './engine.js';

export function createMockProviders() {
  return {
    fcm: new MockPushProvider('fcm'),
    webPush: new MockPushProvider('web_push'),
  } as const;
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
  return new EngineRuntime({
    databaseUrl,
    redisUrl,
    batchSize: Number(environment.NOTIFICATION_BATCH_SIZE ?? 500),
    maxAttempts: Number(environment.NOTIFICATION_MAX_ATTEMPTS ?? 5),
    resolveConcurrency: Number(environment.NOTIFICATION_RESOLVE_CONCURRENCY ?? 4),
    deliveryConcurrency: Number(environment.NOTIFICATION_DELIVERY_CONCURRENCY ?? 8),
  });
}

loadEnv({ quiet: true });
if (process.env.NODE_ENV !== 'test') {
  const runtime = createRuntime();
  runtime.start();
  const timer = setInterval(
    () => void Promise.all([runtime.outbox.publish(), runtime.scheduler.enqueueDue()]),
    1000,
  );
  const shutdown = async () => {
    clearInterval(timer);
    await runtime.close();
  };
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
}
