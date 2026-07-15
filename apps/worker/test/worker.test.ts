import { describe, expect, it } from 'vitest';
import { createMockProviders, createRuntime } from '../src/main.js';

describe('worker provider wiring', () => {
  it('uses mock providers only', async () => {
    const health = await createMockProviders().webPush.testConnection();
    expect(health).toEqual({ provider: 'web_push', status: 'healthy', mock: true });
  });

  it('rejects mock providers in production without the explicit safety flag', () => {
    expect(() =>
      createRuntime({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://local.invalid/test',
        REDIS_URL: 'redis://localhost:56379',
        PUSH_PROVIDER_MODE: 'mock',
      }),
    ).toThrow('Mock providers are disabled in production.');
  });
});
