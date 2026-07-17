import { createHash, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { EngineRuntime } from '@pulse/worker';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TokenService } from '../src/auth/token.service.js';
import { bootstrap } from '../src/main.js';
import { createAuthTestConfig } from './auth-test-helpers.js';

const config = createAuthTestConfig();
const pool = new Pool({ connectionString: config.DATABASE_URL });
const runtime = new EngineRuntime({
  databaseUrl: config.DATABASE_URL,
  redisUrl: config.REDIS_URL,
  batchSize: config.NOTIFICATION_BATCH_SIZE,
  maxAttempts: config.NOTIFICATION_MAX_ATTEMPTS,
  retryBackoffMs: config.NOTIFICATION_RETRY_BACKOFF_MS,
  resolveConcurrency: config.NOTIFICATION_RESOLVE_CONCURRENCY,
  deliveryConcurrency: config.NOTIFICATION_DELIVERY_CONCURRENCY,
  circuitFailurePercent: config.PROVIDER_CIRCUIT_FAILURE_PERCENT,
  circuitMinSamples: config.PROVIDER_CIRCUIT_MIN_SAMPLES,
  circuitConsecutiveFailures: config.PROVIDER_CIRCUIT_CONSECUTIVE_FAILURES,
  mockScenarioDefault: config.MOCK_PROVIDER_DEFAULT_SCENARIO,
  recipientVariancePercent: config.NOTIFICATION_RECIPIENT_VARIANCE_PERCENT,
  recipientVarianceAbsolute: config.NOTIFICATION_RECIPIENT_VARIANCE_ABSOLUTE,
});
const tokens = new TokenService(config);
const organizationId = randomUUID();
const providerConfigId = randomUUID();
const deviceId = randomUUID();
const subscriptionId = randomUUID();
const userIds = {
  editor: randomUUID(),
  approver: randomUUID(),
  sender: randomUUID(),
  viewer: randomUUID(),
};
const sessionIds = {
  editor: randomUUID(),
  approver: randomUUID(),
  sender: randomUUID(),
  viewer: randomUUID(),
};
const accessTokens: Partial<Record<keyof typeof userIds, string>> = {};
let app!: NestFastifyApplication;
let notificationId: string | undefined;

async function createIdentity(
  kind: keyof typeof userIds,
  permissions: readonly string[],
  mfa: boolean,
): Promise<void> {
  const roleId = randomUUID();
  const slug = `notification-e2e-${kind}-${roleId}`;
  await pool.query('INSERT INTO roles(id,organization_id,name,slug) VALUES($1,$2,$3,$4)', [
    roleId,
    organizationId,
    `${kind} role`,
    slug,
  ]);
  if (permissions.length > 0)
    await pool.query(
      `INSERT INTO role_permissions(role_id,permission_id)
       SELECT $1,id FROM permissions WHERE code=ANY($2::text[])`,
      [roleId, permissions],
    );
  await pool.query(
    `INSERT INTO users(id,organization_id,email,display_name,status,email_verified_at)
     VALUES($1,$2,$3,$4,'active',now())`,
    [userIds[kind], organizationId, `${userIds[kind]}@example.test`, `${kind} user`],
  );
  await pool.query('INSERT INTO user_roles(user_id,role_id) VALUES($1,$2)', [
    userIds[kind],
    roleId,
  ]);
  await pool.query(
    `INSERT INTO sessions
      (id,user_id,refresh_token_hash,family_id,expires_at,last_used_at,mfa_authenticated_at)
     VALUES($1,$2,$3,$4,now()+interval '1 hour',now(),CASE WHEN $5 THEN now() END)`,
    [
      sessionIds[kind],
      userIds[kind],
      createHash('sha256').update(`refresh:${sessionIds[kind]}`).digest('hex'),
      randomUUID(),
      mfa,
    ],
  );
  accessTokens[kind] = await tokens.sign({
    sub: userIds[kind],
    org: organizationId,
    sid: sessionIds[kind],
    roles: [slug],
    permissionsVersion: 1,
    mfa,
    amr: mfa ? ['pwd', 'otp'] : ['pwd'],
  });
}

function auth(kind: keyof typeof userIds): Record<string, string> {
  return { authorization: `Bearer ${String(accessTokens[kind])}` };
}

beforeAll(async () => {
  await pool.query(
    `INSERT INTO organizations(id,name,slug,status)
     VALUES($1,'Notification Engine E2E',$2,'active')`,
    [organizationId, `notification-e2e-${organizationId}`],
  );
  await pool.query(
    `INSERT INTO organization_settings(organization_id)
     VALUES($1) ON CONFLICT(organization_id) DO NOTHING`,
    [organizationId],
  );
  await createIdentity('editor', ['notifications.read', 'notifications.create'], false);
  await createIdentity('approver', ['notifications.read', 'notifications.approve'], true);
  await createIdentity(
    'sender',
    ['notifications.read', 'notifications.send', 'notifications.cancel'],
    true,
  );
  await createIdentity('viewer', [], false);
  await pool.query(
    `INSERT INTO provider_configs
      (id,organization_id,provider,name,environment,enabled,project_identifier,config)
     VALUES($1,$2,'fcm','E2E mock FCM','development',true,'mock-e2e','{}'::jsonb)`,
    [providerConfigId, organizationId],
  );
  await pool.query(
    `INSERT INTO devices(id,organization_id,platform,environment,installation_id)
     VALUES($1,$2,'android','development',$3)`,
    [deviceId, organizationId, `e2e-${deviceId}`],
  );
  await pool.query(
    `INSERT INTO push_subscriptions
      (id,organization_id,device_id,provider_config_id,platform,status,
       token_ciphertext,token_fingerprint)
     VALUES($1,$2,$3,$4,'android','active',$5,$6)`,
    [
      subscriptionId,
      organizationId,
      deviceId,
      providerConfigId,
      Buffer.from('e2e-encrypted-placeholder'),
      createHash('sha256').update(subscriptionId).digest('hex'),
    ],
  );
  app = await bootstrap({ config });
  await app.init();
});

afterAll(async () => {
  // Setup may fail before Nest assigns the application; cleanup must remain safe.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (app) await app.close();
  await runtime.close();
  await pool.query('DELETE FROM notification_metrics_daily WHERE organization_id=$1', [
    organizationId,
  ]);
  await pool.query('DELETE FROM delivery_attempts WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM delivery_batch_recipients WHERE organization_id=$1', [
    organizationId,
  ]);
  await pool.query(
    'DELETE FROM delivery_batches WHERE notification_id IN (SELECT id FROM notifications WHERE organization_id=$1)',
    [organizationId],
  );
  await pool.query('DELETE FROM idempotency_records WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM outbox_events WHERE organization_id=$1', [organizationId]);
  await pool.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_immutable');
  await pool.query('DELETE FROM audit_logs WHERE organization_id=$1', [organizationId]);
  await pool.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_immutable');
  await pool.query('DELETE FROM security_events WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM notifications WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM push_subscriptions WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM devices WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM provider_configs WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM sessions WHERE user_id=ANY($1::uuid[])', [Object.values(userIds)]);
  await pool.query('DELETE FROM user_roles WHERE user_id=ANY($1::uuid[])', [
    Object.values(userIds),
  ]);
  await pool.query('DELETE FROM roles WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM users WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
  await pool.end();
});

describe('Notification Engine Phase 1 E2E', () => {
  it('runs the breaking-news dual-control workflow to terminal mock metrics', async () => {
    const denied = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { ...auth('viewer'), 'idempotency-key': randomUUID() },
      payload: { title: 'Denied', body: 'Denied', targets: [{ type: 'all' }] },
    });
    expect(denied.statusCode).toBe(403);

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications',
      headers: { ...auth('editor'), 'idempotency-key': randomUUID() },
      payload: {
        title: 'Breaking E2E',
        body: 'Deterministic mock delivery',
        priority: 'breaking',
        ttlSeconds: 60,
        targets: [{ type: 'all' }],
      },
    });
    expect(created.statusCode).toBe(201);
    notificationId = created.json<{ id: string }>().id;

    const submitted = await app.inject({
      method: 'POST',
      url: `/api/v1/notifications/${notificationId}/submit-approval`,
      headers: auth('editor'),
    });
    expect(submitted.statusCode).toBe(201);
    const approved = await app.inject({
      method: 'POST',
      url: `/api/v1/notifications/${notificationId}/approve`,
      headers: auth('approver'),
      payload: { comment: 'Independent E2E approval' },
    });
    expect(approved.statusCode).toBe(201);
    const version = approved.json<{ version: number }>().version;

    const stepUp = await tokens.signStepUp({
      userId: userIds.sender,
      organizationId,
      sessionId: sessionIds.sender,
      action: 'notifications.send',
      resourceId: notificationId,
      recipientCount: 1,
      notificationVersion: version,
      oneTime: true,
      authTime: Math.floor(Date.now() / 1000),
    });
    const idempotencyKey = randomUUID();
    const sendPayload = { expectedRecipientCount: 1, notificationVersion: version };
    const sent = await app.inject({
      method: 'POST',
      url: `/api/v1/notifications/${notificationId}/send`,
      headers: { ...auth('sender'), 'x-step-up-token': stepUp, 'idempotency-key': idempotencyKey },
      payload: sendPayload,
    });
    expect(sent.statusCode).toBe(202);

    const replayStepUp = await tokens.signStepUp({
      userId: userIds.sender,
      organizationId,
      sessionId: sessionIds.sender,
      action: 'notifications.send',
      resourceId: notificationId,
      recipientCount: 1,
      notificationVersion: version,
      oneTime: true,
      authTime: Math.floor(Date.now() / 1000),
    });
    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/notifications/${notificationId}/send`,
      headers: {
        ...auth('sender'),
        'x-step-up-token': replayStepUp,
        'idempotency-key': idempotencyKey,
      },
      payload: sendPayload,
    });
    expect(replay.statusCode).toBe(202);
    expect(replay.json()).toEqual(sent.json());

    expect(await runtime.resolver.resolve(notificationId)).toBe(1);
    const batch = await pool.query<{ id: string }>(
      'SELECT id FROM delivery_batches WHERE notification_id=$1',
      [notificationId],
    );
    expect(batch.rows).toHaveLength(1);
    await runtime.delivery.deliver(String(batch.rows[0]?.id));
    expect(await runtime.finalizer.finalize(notificationId)).toBe('completed');
    await runtime.metrics.aggregate(notificationId);

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/notifications/${notificationId}`,
      headers: auth('sender'),
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json<{ status: string; metrics: readonly unknown[] }>()).toMatchObject({
      status: 'completed',
    });
    expect(detail.json<{ metrics: readonly unknown[] }>().metrics).toHaveLength(1);
    expect(
      (
        await pool.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM delivery_attempts WHERE notification_id=$1',
          [notificationId],
        )
      ).rows[0]?.count,
    ).toBe('1');
  }, 20_000);
});
