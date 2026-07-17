import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap } from '../src/main.js';
import { createAuthTestConfig } from './auth-test-helpers.js';

const organizationId = randomUUID();
const slug = `provider-e2e-${randomUUID()}`;
const config = createAuthTestConfig({
  SDK_ORGANIZATION_SLUG: slug,
  WEB_PUSH_ALLOWED_ORIGINS: 'https://www.halktv.com.tr',
  PROVIDER_TEST_MODE: 'true',
});
const pool = new Pool({ connectionString: config.DATABASE_URL });
let app: NestFastifyApplication;

beforeAll(async () => {
  await pool.query(
    `INSERT INTO organizations(id,name,slug,status)
     VALUES($1,'Provider E2E',$2,'active')`,
    [organizationId, slug],
  );
  await pool.query(
    `INSERT INTO provider_configs
      (organization_id,provider,name,environment,enabled,public_key,secret_reference,config)
     VALUES($1,'web_push','Provider E2E Web','development',true,'public-e2e-key',
       'file:C:/run/secrets/vapid','{"subject":"mailto:ops@example.test"}'::jsonb)`,
    [organizationId],
  );
  app = await bootstrap({ config });
  await app.init();
});

afterAll(async () => {
  // Initialization may fail before the application variable is assigned.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (app) await app.close();
  await pool.end();
});

describe('provider delivery HTTP API', () => {
  it('registers a browser safely, exposes only public VAPID config and protects operations', async () => {
    const configResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/sdk/web-push/config',
      headers: { origin: 'https://www.halktv.com.tr' },
    });
    expect(configResponse.statusCode).toBe(200);
    expect(configResponse.json()).toEqual({
      enabled: true,
      vapidPublicKey: 'public-e2e-key',
      serviceWorkerPath: '/push-service-worker.js',
      serviceWorkerScope: '/',
    });

    const registration = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/register',
      headers: { origin: 'https://www.halktv.com.tr' },
      payload: {
        installationId: `browser-${randomUUID()}`,
        platform: 'web',
        environment: 'development',
        push: {
          provider: 'web_push',
          subscription: {
            endpoint: `https://push.example.test/${randomUUID()}`,
            keys: { p256dh: 'base64url-p256dh-value', auth: 'base64url-auth-value' },
          },
        },
        device: { browserName: 'E2E Browser' },
        topicSlugs: [],
      },
    });
    expect(registration.statusCode).toBe(201);
    expect(registration.body).not.toMatch(/push\.example|p256dh|auth-value/u);

    const protectedResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/providers',
    });
    expect(protectedResponse.statusCode).toBe(401);

    const unsignedEvent = await app.inject({
      method: 'POST',
      url: '/api/v1/sdk/notification-events',
      headers: { origin: 'https://www.halktv.com.tr' },
      payload: {
        eventId: `event-${randomUUID()}`,
        eventType: 'clicked',
        eventToken: 'unsigned-arbitrary-notification-token',
        occurredAt: new Date().toISOString(),
        metadata: {},
      },
    });
    expect(unsignedEvent.statusCode).toBe(401);
    expect(unsignedEvent.json()).toMatchObject({ error: { code: 'EVENT_TOKEN_INVALID' } });
  });
});
