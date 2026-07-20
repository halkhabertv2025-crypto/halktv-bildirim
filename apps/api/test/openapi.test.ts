import { afterEach, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { bootstrap } from '../src/main.js';
import { currentOpenApiDocument } from '../src/openapi/openapi.document.js';
import { createAuthTestConfig } from './auth-test-helpers.js';

let app: NestFastifyApplication | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('OpenAPI', () => {
  it('generates a 3.1 document without internal operational endpoints', async () => {
    app = await bootstrap({ config: createAuthTestConfig() });
    await app.init();
    const document = currentOpenApiDocument();

    expect(document.openapi).toBe('3.1.0');
    expect(document.paths['/api/v1/notifications']).toBeDefined();
    expect(document.paths['/api/v1/devices/register']).toBeDefined();
    expect(document.paths['/api/v1/internal/metrics']).toBeUndefined();
    expect(document.components?.schemas?.ErrorResponse).toBeDefined();
  });

  it('publishes the document without credentials only outside production', async () => {
    app = await bootstrap({ config: createAuthTestConfig() });
    await app.init();
    const response = await app.inject({ method: 'GET', url: '/api/openapi.json' });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ openapi: string }>().openapi).toBe('3.1.0');
  });

  it('protects the production document with the normal authentication guards', async () => {
    app = await bootstrap({
      config: {
        ...createAuthTestConfig(),
        NODE_ENV: 'production',
        AUTH_SECURE_COOKIE: true,
      },
    });
    await app.init();
    const response = await app.inject({ method: 'GET', url: '/api/openapi.json' });

    expect(response.statusCode).toBe(401);
    expect(response.json<{ error: { code: string } }>().error.code).toBe('AUTH_TOKEN_INVALID');
  });
});
