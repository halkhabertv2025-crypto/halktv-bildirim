import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signNotificationEventToken } from '@pulse/shared';
import { DatabaseService } from '../src/auth/database.service.js';
import { RateLimitService } from '../src/auth/rate-limit.service.js';
import type { PermissionContext, RequestMetadata } from '../src/auth/auth.types.js';
import {
  DeviceService,
  NotificationEventService,
  ProviderService,
} from '../src/providers/provider.service.js';
import { createAuthTestConfig } from './auth-test-helpers.js';

const organizationId = randomUUID();
const organizationSlug = `provider-${randomUUID()}`;
const userId = randomUUID();
const fcmProviderId = randomUUID();
const webProviderId = randomUUID();
const topicId = randomUUID();
const notificationId = randomUUID();
const request: RequestMetadata = {
  requestId: randomUUID(),
  ipAddress: '127.0.0.1',
  userAgent: 'provider-integration-test',
};
const config = createAuthTestConfig({
  SDK_ORGANIZATION_SLUG: organizationSlug,
  WEB_PUSH_ALLOWED_ORIGINS: 'https://www.halktv.com.tr',
  PROVIDER_TEST_MODE: 'true',
});
const pool = new Pool({ connectionString: config.DATABASE_URL });
const database = new DatabaseService(config);
const rateLimits = new RateLimitService(config);
const devices = new DeviceService(database, rateLimits, config);
const providers = new ProviderService(database, config);
const events = new NotificationEventService(database, rateLimits, config);
const actor: PermissionContext = {
  actorType: 'user',
  organizationId,
  userId,
  sessionId: randomUUID(),
  roles: ['owner'],
  permissions: new Set(['devices.read', 'devices.manage', 'settings.manage', 'operations.manage']),
  mfaAuthenticatedAt: new Date(),
  amr: ['pwd', 'mfa'],
  authTime: Math.floor(Date.now() / 1000),
};

beforeAll(async () => {
  await rateLimits.onModuleInit();
  await pool.query(
    `INSERT INTO organizations(id,name,slug,status)
     VALUES($1,'Provider Delivery Test',$2,'active')`,
    [organizationId, organizationSlug],
  );
  await pool.query(
    `INSERT INTO users(id,organization_id,email,display_name,status)
     VALUES($1,$2,$3,'Provider Tester','active')`,
    [userId, organizationId, `provider-${randomUUID()}@example.test`],
  );
  await pool.query(
    `INSERT INTO provider_configs
      (id,organization_id,provider,name,environment,enabled,project_identifier,
       secret_reference,config)
     VALUES($1,$2,'fcm','Test FCM','development',true,'project-test',
       'file:C:/run/secrets/firebase','{}'::jsonb)`,
    [fcmProviderId, organizationId],
  );
  await pool.query(
    `INSERT INTO provider_configs
      (id,organization_id,provider,name,environment,enabled,public_key,
       secret_reference,config)
     VALUES($1,$2,'web_push','Test Web Push','development',true,'public-test-key',
       'file:C:/run/secrets/vapid','{"subject":"mailto:ops@example.test"}'::jsonb)`,
    [webProviderId, organizationId],
  );
  await pool.query(
    `INSERT INTO topics(id,organization_id,name,slug,is_public)
     VALUES($1,$2,'Politics','politics',true)`,
    [topicId, organizationId],
  );
  await pool.query(
    `INSERT INTO notifications
      (id,organization_id,status,priority,title,body,created_by_user_id,
       queued_at,send_started_at,send_completed_at)
     VALUES($1,$2,'completed','normal','Event test','Body',$3,now(),now(),now())`,
    [notificationId, organizationId, userId],
  );
});

afterAll(async () => {
  await rateLimits.onModuleDestroy();
  await database.onModuleDestroy();
  await pool.end();
});

describe('provider delivery registration and event ingestion', () => {
  it('registers mobile subscriptions, refreshes tokens and reconciles duplicates', async () => {
    const installationId = `mobile-${randomUUID()}`;
    const first = await devices.register(
      {
        installationId,
        platform: 'android',
        environment: 'development',
        push: { provider: 'fcm', token: 'mobile-token-value-one' },
        device: { appVersion: '1.0.0' },
        topicSlugs: ['politics'],
      },
      request,
    );
    const repeated = await devices.register(
      {
        installationId,
        platform: 'android',
        environment: 'development',
        push: { provider: 'fcm', token: 'mobile-token-value-one' },
        device: { appVersion: '1.1.0' },
        topicSlugs: ['politics'],
      },
      request,
    );
    expect(repeated.subscriptionId).toBe(first.subscriptionId);
    await expect(
      devices.updateTopicsByInstallation(installationId, ['politics'], request),
    ).resolves.toEqual({ installationId, topics: ['politics'] });
    await expect(devices.updateTopicsByInstallation(installationId, [], request)).resolves.toEqual({
      installationId,
      topics: [],
    });
    const refreshed = await devices.register(
      {
        installationId,
        platform: 'android',
        environment: 'development',
        push: { provider: 'fcm', token: 'mobile-token-value-two' },
        device: {},
        topicSlugs: [],
      },
      request,
    );
    expect(refreshed.subscriptionId).not.toBe(first.subscriptionId);
    const reassigned = await devices.register(
      {
        installationId: `mobile-reassigned-${randomUUID()}`,
        platform: 'android',
        environment: 'development',
        push: { provider: 'fcm', token: 'mobile-token-value-two' },
        device: {},
        topicSlugs: [],
      },
      request,
    );
    expect(reassigned.subscriptionId).toBe(refreshed.subscriptionId);
    const rows = await pool.query<{
      status: string;
      token_ciphertext: Buffer;
    }>(
      `SELECT status,token_ciphertext FROM push_subscriptions
        WHERE id=ANY($1::uuid[]) ORDER BY created_at`,
      [[first.subscriptionId, refreshed.subscriptionId]],
    );
    expect(rows.rows.map((row) => row.status).sort()).toEqual(['active', 'unsubscribed']);
    expect(rows.rows.some((row) => row.token_ciphertext.toString().includes('mobile-token'))).toBe(
      false,
    );
  });

  it('registers, replaces and unsubscribes encrypted browser subscriptions', async () => {
    const installationId = `browser-${randomUUID()}`;
    const first = await devices.register(
      {
        installationId,
        platform: 'web',
        environment: 'development',
        push: {
          provider: 'web_push',
          subscription: {
            endpoint: `https://push.example.test/${randomUUID()}`,
            keys: { p256dh: 'base64url-p256dh-value', auth: 'base64url-auth-value' },
          },
        },
        device: { browserName: 'Test Browser' },
        topicSlugs: ['politics'],
      },
      request,
    );
    const replacement = await devices.register(
      {
        installationId,
        platform: 'web',
        environment: 'development',
        push: {
          provider: 'web_push',
          subscription: {
            endpoint: `https://push.example.test/${randomUUID()}`,
            keys: { p256dh: 'base64url-p256dh-new', auth: 'base64url-auth-new' },
          },
        },
        device: {},
        topicSlugs: [],
      },
      request,
    );
    expect(replacement.subscriptionId).not.toBe(first.subscriptionId);
    const admin = await devices.getSubscription(replacement.subscriptionId, actor);
    expect(JSON.stringify(admin)).not.toMatch(/endpoint|p256dh|auth_key|ciphertext/u);
    await expect(devices.unsubscribe(replacement.deviceId, request)).resolves.toMatchObject({
      deactivated: 1,
    });
  });

  it('isolates environments and rejects invalid Web Push endpoints', async () => {
    await expect(
      devices.register(
        {
          installationId: `wrong-env-${randomUUID()}`,
          platform: 'android',
          environment: 'staging',
          push: { provider: 'fcm', token: 'mobile-token-staging' },
          device: {},
          topicSlugs: [],
        },
        request,
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    await expect(
      devices.register(
        {
          installationId: `bad-web-${randomUUID()}`,
          platform: 'web',
          environment: 'development',
          push: {
            provider: 'web_push',
            subscription: {
              endpoint: 'http://push.example.test/insecure',
              keys: { p256dh: 'base64url-p256dh', auth: 'base64url-auth' },
            },
          },
          device: {},
          topicSlugs: [],
        },
        request,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_WEB_PUSH_SUBSCRIPTION' });
  });

  it('ingests signed bound events idempotently and rejects the wrong binding', async () => {
    const registration = await devices.register(
      {
        installationId: `event-${randomUUID()}`,
        platform: 'android',
        environment: 'development',
        push: { provider: 'fcm', token: `event-token-${randomUUID()}` },
        device: {},
        topicSlugs: [],
      },
      request,
    );
    const token = signNotificationEventToken(
      {
        organizationId,
        notificationId,
        subscriptionId: registration.subscriptionId,
        deviceId: registration.deviceId,
        expiresAt: Math.floor(Date.now() / 1000) + 60,
      },
      config.NOTIFICATION_EVENT_HMAC_SECRET,
    );
    const event = {
      eventId: `event-${randomUUID()}`,
      eventType: 'clicked' as const,
      eventToken: token,
      occurredAt: new Date().toISOString(),
      metadata: { source: 'service-worker', token: 'must-not-be-persisted' },
    };
    await expect(events.ingest(event, request)).resolves.toEqual({
      accepted: true,
      duplicate: false,
    });
    await expect(events.ingest(event, request)).resolves.toEqual({
      accepted: true,
      duplicate: true,
    });
    const persistedEvent = await pool.query<{
      ip_address: string;
      metadata: Record<string, unknown>;
    }>(
      `SELECT host(ip_address) AS ip_address,metadata FROM notification_events
        WHERE organization_id=$1 AND event_id=$2`,
      [organizationId, event.eventId],
    );
    expect(persistedEvent.rows[0]).toMatchObject({
      ip_address: '127.0.0.0',
      metadata: { source: 'service-worker' },
    });
    const wrong = signNotificationEventToken(
      {
        organizationId,
        notificationId: randomUUID(),
        subscriptionId: registration.subscriptionId,
        deviceId: registration.deviceId,
        expiresAt: Math.floor(Date.now() / 1000) + 60,
      },
      config.NOTIFICATION_EVENT_HMAC_SECRET,
    );
    await expect(
      events.ingest({ ...event, eventId: `event-${randomUUID()}`, eventToken: wrong }, request),
    ).rejects.toMatchObject({ code: 'EVENT_BINDING_INVALID' });

    const expired = signNotificationEventToken(
      {
        organizationId,
        notificationId,
        subscriptionId: registration.subscriptionId,
        deviceId: registration.deviceId,
        expiresAt: Math.floor(Date.now() / 1000) - 1,
      },
      config.NOTIFICATION_EVENT_HMAC_SECRET,
    );
    await expect(
      events.ingest({ ...event, eventId: `event-${randomUUID()}`, eventToken: expired }, request),
    ).rejects.toMatchObject({ code: 'EVENT_TOKEN_INVALID' });

    const limitedConfig = createAuthTestConfig({
      SDK_ORGANIZATION_SLUG: organizationSlug,
      SDK_EVENT_RATE_LIMIT_MAX: '1',
      NOTIFICATION_EVENT_HMAC_SECRET: config.NOTIFICATION_EVENT_HMAC_SECRET,
    });
    const limitedRateLimits = new RateLimitService(limitedConfig);
    await limitedRateLimits.onModuleInit();
    try {
      const limitedEvents = new NotificationEventService(
        database,
        limitedRateLimits,
        limitedConfig,
      );
      const limitedRequest = { ...request, ipAddress: `rate-${randomUUID()}` };
      await expect(
        limitedEvents.ingest({ ...event, eventId: `event-${randomUUID()}` }, limitedRequest),
      ).resolves.toMatchObject({ accepted: true });
      await expect(
        limitedEvents.ingest({ ...event, eventId: `event-${randomUUID()}` }, limitedRequest),
      ).rejects.toMatchObject({ code: 'RATE_LIMITED', statusCode: 429 });
    } finally {
      await limitedRateLimits.onModuleDestroy();
    }
  });

  it('queues exactly one confirmed provider test for a marked recipient', async () => {
    const registration = await devices.register(
      {
        installationId: `provider-test-${randomUUID()}`,
        platform: 'android',
        environment: 'development',
        push: { provider: 'fcm', token: `provider-test-token-${randomUUID()}` },
        device: {},
        topicSlugs: [],
      },
      request,
    );
    await pool.query(
      `INSERT INTO notification_test_recipients(organization_id,name,device_id,created_by_user_id)
       VALUES($1,'provider-smoke',$2,$3)`,
      [organizationId, registration.deviceId, userId],
    );
    await expect(
      providers.requestTest(fcmProviderId, registration.subscriptionId, actor, request),
    ).resolves.toMatchObject({ status: 'queued', provider: 'fcm' });
    const outbox = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM outbox_events
        WHERE organization_id=$1 AND event_type='provider.test_requested'
          AND payload->>'subscriptionId'=$2`,
      [organizationId, registration.subscriptionId],
    );
    expect(outbox.rows[0]?.count).toBe('1');
    await expect(
      providers.requestTest(
        fcmProviderId,
        registration.subscriptionId,
        { ...actor, permissions: new Set() },
        request,
      ),
    ).rejects.toMatchObject({ code: 'AUTH_PERMISSION_DENIED' });
  });
});
