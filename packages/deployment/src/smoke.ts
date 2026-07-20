import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { isMain } from './process.js';

function required(environment: NodeJS.ProcessEnv, name: string): string {
  const value = environment[name];
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

async function api(
  baseUrl: string,
  accessToken: string,
  path: string,
  body: unknown,
  idempotencyKey?: string,
): Promise<Readonly<Record<string, unknown>>> {
  const response = await fetch(`${baseUrl.replace(/\/$/u, '')}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const result = (await response.json()) as Readonly<Record<string, unknown>>;
  if (!response.ok)
    throw new Error(`Staging API rejected ${path} with HTTP ${String(response.status)}.`);
  return result;
}

export async function runStagingSmoke(environment: NodeJS.ProcessEnv) {
  if (environment.DEPLOYMENT_ENVIRONMENT !== 'staging' || environment.NODE_ENV !== 'staging') {
    throw new Error('Smoke test is restricted to staging.');
  }
  if (environment.PUSH_PROVIDER_MODE !== 'real') {
    throw new Error('Smoke test requires real staging provider mode.');
  }
  if (environment.STAGING_SMOKE_CONFIRM !== 'SEND_ONE_REGISTERED_TEST_RECIPIENT') {
    throw new Error('STAGING_SMOKE_CONFIRM=SEND_ONE_REGISTERED_TEST_RECIPIENT is required.');
  }
  const organizationId = required(environment, 'STAGING_ORGANIZATION_ID');
  const subscriptionId = required(environment, 'STAGING_TEST_SUBSCRIPTION_ID');
  const accessToken = required(environment, 'STAGING_SMOKE_ACCESS_TOKEN');
  const databaseUrl = required(environment, 'DATABASE_URL');
  const apiBase = required(environment, 'NEXT_PUBLIC_API_BASE_URL');
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const recipient = await pool.query<{
      device_id: string;
      provider_config_id: string;
      environment: string;
      status: string;
    }>(
      `SELECT ps.device_id,ps.provider_config_id,pc.environment,ps.status
         FROM push_subscriptions ps
         JOIN provider_configs pc ON pc.id=ps.provider_config_id
         JOIN notification_test_recipients tr
           ON tr.device_id=ps.device_id AND tr.organization_id=ps.organization_id
        WHERE ps.id=$1 AND ps.organization_id=$2 AND ps.deleted_at IS NULL`,
      [subscriptionId, organizationId],
    );
    const target = recipient.rows[0];
    if (target?.environment !== 'staging' || target.status !== 'active') {
      throw new Error('Explicit subscription is not an active registered staging test recipient.');
    }
    const idempotencyKey = `staging-smoke-${randomUUID()}`;
    const created = await api(
      apiBase,
      accessToken,
      '/notifications',
      {
        title: '[STAGING TEST] Tek alıcı doğrulaması',
        body: 'Otomatik staging kabul testi; üretim yayını değildir.',
        priority: 'low',
        ttlSeconds: 300,
        customData: { stagingSmoke: 'true' },
        targets: [{ type: 'device', deviceId: target.device_id, include: true }],
      },
      idempotencyKey,
    );
    const notificationId = String(created.id);
    await api(apiBase, accessToken, `/notifications/${notificationId}/test-send`, {
      deviceIds: [target.device_id],
      reason: 'Guarded staging acceptance smoke test',
    });

    const deadline = Date.now() + Number(environment.STAGING_SMOKE_TIMEOUT_MS ?? 120_000);
    while (Date.now() < deadline) {
      const state = await pool.query<{
        status: string;
        attempt_count: number;
        audit_count: number;
        recipient_count: number;
      }>(
        `SELECT n.status,
           (SELECT count(*)::int FROM delivery_attempts da WHERE da.notification_id=n.id) AS attempt_count,
           (SELECT count(*)::int FROM audit_logs al WHERE al.resource_id=n.id) AS audit_count,
           (SELECT count(DISTINCT da.push_subscription_id)::int
              FROM delivery_attempts da WHERE da.notification_id=n.id) AS recipient_count
         FROM notifications n WHERE n.id=$1 AND n.organization_id=$2`,
        [notificationId, organizationId],
      );
      const result = state.rows[0];
      if (result && result.attempt_count > 0) {
        if (result.recipient_count !== 1 || result.audit_count < 2) {
          throw new Error('Smoke test recipient or audit invariants failed.');
        }
        return {
          status: 'completed',
          notificationId,
          subscriptionId,
          recipientCount: result.recipient_count,
          deliveryAttempts: result.attempt_count,
          auditRecords: result.audit_count,
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    throw new Error('Smoke test did not reach a delivery-attempt terminal observation in time.');
  } finally {
    await pool.end();
  }
}

if (isMain(import.meta.url)) {
  const result = await runStagingSmoke(process.env);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
