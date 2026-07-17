import { describe, expect, it } from 'vitest';
import { createMockProviders, createRuntime } from '../src/main.js';

describe('worker provider wiring', () => {
  it('uses mock providers only', async () => {
    const health = await createMockProviders().webPush.testConnection();
    expect(health).toEqual({ provider: 'web_push', status: 'healthy', mock: true });
  });

  it('requires real, complete provider configuration in production', () => {
    expect(() =>
      createRuntime({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://local.invalid/test',
        REDIS_URL: 'redis://localhost:56379',
        PUSH_PROVIDER_MODE: 'mock',
      }),
    ).toThrow('Production requires real push provider mode.');
    expect(() =>
      createRuntime({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://local.invalid/test',
        REDIS_URL: 'redis://localhost:56379',
        PUSH_PROVIDER_MODE: 'real',
      }),
    ).toThrow('Real push provider configuration is incomplete.');
  });

  it('rejects invalid mock scenario and retry configuration', () => {
    const base = {
      DATABASE_URL: 'postgresql://local.invalid/test',
      REDIS_URL: 'redis://localhost:56379',
    };
    expect(() =>
      createRuntime({ ...base, MOCK_PROVIDER_DEFAULT_SCENARIO: 'real-network' }),
    ).toThrow('MOCK_PROVIDER_DEFAULT_SCENARIO is invalid.');
    expect(() => createRuntime({ ...base, NOTIFICATION_RETRY_BACKOFF_MS: 'soon' })).toThrow(
      'NOTIFICATION_RETRY_BACKOFF_MS must be comma-separated milliseconds.',
    );
  });
});
