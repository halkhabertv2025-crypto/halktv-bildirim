import { NOTIFICATION_QUEUES } from '@pulse/shared';
import { Pool } from 'pg';
import { createClient } from 'redis';
import { sanitizedResult, validateDeploymentEnvironment } from './config.js';
import { verifyMigrations } from './migration-verify.js';
import { isMain } from './process.js';

interface Check {
  readonly name: string;
  readonly status: 'pass' | 'warn';
  readonly detail: string;
}

function requiredValue(environment: NodeJS.ProcessEnv, name: string): string {
  const value = environment[name];
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

async function health(url: string, name: string): Promise<Check> {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`${name} returned HTTP ${String(response.status)}.`);
  return { name, status: 'pass', detail: 'reachable' };
}

export async function verifyStaging(environment: NodeJS.ProcessEnv): Promise<readonly Check[]> {
  const validation = validateDeploymentEnvironment(environment);
  if (validation.errors.length > 0) {
    throw new Error(JSON.stringify(sanitizedResult(validation)));
  }
  const databaseUrl = requiredValue(environment, 'DATABASE_URL');
  const redisUrl = requiredValue(environment, 'REDIS_URL');
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const redis = createClient({ url: redisUrl });
  redis.on('error', () => undefined);
  try {
    await pool.query('SELECT 1');
    const migrations = await verifyMigrations(databaseUrl);
    await redis.connect();
    if ((await redis.ping()) !== 'PONG') throw new Error('Redis readiness failed.');
    const provider = await pool.query<{ invalid: number }>(
      `SELECT count(*)::int AS invalid
         FROM provider_configs
        WHERE enabled AND deleted_at IS NULL
          AND environment=$1::device_environment
          AND (
            (provider='fcm' AND (project_identifier IS NULL OR secret_reference IS NULL))
            OR
            (provider='web_push' AND
              (public_key IS NULL OR secret_reference IS NULL OR NOT config ? 'subject'))
          )`,
      [environment.DEPLOYMENT_ENVIRONMENT],
    );
    if ((provider.rows[0]?.invalid ?? 1) > 0) {
      throw new Error('Enabled provider configuration is invalid.');
    }
    const testRecipient = environment.STAGING_TEST_SUBSCRIPTION_ID
      ? await pool.query(
          `SELECT 1
             FROM notification_test_recipients tr
             JOIN push_subscriptions ps ON ps.device_id=tr.device_id
            WHERE ps.id=$1 AND ps.organization_id=$2 AND ps.deleted_at IS NULL`,
          [environment.STAGING_TEST_SUBSCRIPTION_ID, environment.STAGING_ORGANIZATION_ID],
        )
      : { rowCount: 0 };
    const apiUrl = requiredValue(environment, 'API_PUBLIC_URL');
    const adminUrl = requiredValue(environment, 'ADMIN_PUBLIC_URL');
    return [
      { name: 'environment', status: 'pass', detail: 'validated without placeholders' },
      { name: 'postgresql', status: 'pass', detail: 'connected' },
      {
        name: 'migrations',
        status: 'pass',
        detail: `${String(migrations.applied)} applied, 0 pending`,
      },
      { name: 'redis', status: 'pass', detail: 'connected' },
      {
        name: 'queues',
        status: 'pass',
        detail: `${String(NOTIFICATION_QUEUES.length)} registered`,
      },
      { name: 'providers', status: 'pass', detail: 'configuration metadata valid' },
      await health(`${apiUrl.replace(/\/$/u, '')}/health/ready`, 'api readiness'),
      await health(`${adminUrl.replace(/\/$/u, '')}/api/health/ready`, 'admin readiness'),
      testRecipient.rowCount === 1
        ? { name: 'test recipient', status: 'pass', detail: 'explicit recipient registered' }
        : { name: 'test recipient', status: 'warn', detail: 'optional smoke test unavailable' },
    ];
  } finally {
    if (redis.isOpen) await redis.quit();
    await pool.end();
  }
}

if (isMain(import.meta.url)) {
  const checks = await verifyStaging(process.env);
  process.stdout.write(`${JSON.stringify({ status: 'ok', checks }, null, 2)}\n`);
}
