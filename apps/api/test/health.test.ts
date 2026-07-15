import { afterEach, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { bootstrap } from '../src/main.js';
import { createAuthTestConfig } from './auth-test-helpers.js';
let app: NestFastifyApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});
describe('health', () => {
  it('reports liveness', async () => {
    app = await bootstrap({ config: createAuthTestConfig() });
    await app.init();
    const response = await app.inject({ method: 'GET', url: '/api/v1/health/live' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', service: 'api' });
  });
});
