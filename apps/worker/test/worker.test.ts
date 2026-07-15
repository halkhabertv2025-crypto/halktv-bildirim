import { describe, expect, it } from 'vitest';
import { createMockProviders } from '../src/main.js';

describe('worker provider wiring', () => {
  it('uses mock providers only', async () => {
    const health = await createMockProviders().webPush.testConnection();
    expect(health).toEqual({ provider: 'web_push', status: 'healthy', mock: true });
  });
});
