import { access } from 'node:fs/promises';
import { Pool } from 'pg';
import { createClient } from 'redis';

export interface ReadinessCheck {
  readonly name: string;
  readonly required: boolean;
  readonly passed: boolean;
  readonly detail: string;
}

export interface ReadinessSnapshot {
  readonly healthy: boolean;
  readonly checkedAt: string;
  readonly checks: readonly ReadinessCheck[];
}

export function readinessSnapshot(checks: readonly ReadinessCheck[]): ReadinessSnapshot {
  return {
    healthy: checks.every((check) => !check.required || check.passed),
    checkedAt: new Date().toISOString(),
    checks,
  };
}

export async function verifyCutoverReadiness(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<ReadinessSnapshot> {
  const checks: ReadinessCheck[] = [];
  const databaseUrl = environment.DATABASE_URL;
  const redisUrl = environment.REDIS_URL;
  checks.push(flag(environment, 'STAGING_ACCEPTANCE_COMPLETED', 'staging acceptance'));
  checks.push(flag(environment, 'POSTGRES_BACKUP_CHECKSUM_VERIFIED', 'backup checksum'));
  checks.push(flag(environment, 'PROVIDER_CIRCUIT_BREAKERS_CLOSED', 'provider circuit breakers'));
  checks.push(flag(environment, 'PRODUCTION_TEST_RECIPIENTS_VERIFIED', 'test recipients'));
  checks.push(
    valueCheck(
      'provider mode',
      environment.PUSH_PROVIDER_MODE === 'real',
      environment.PUSH_PROVIDER_MODE === 'real' ? 'real' : 'must be real',
    ),
  );
  checks.push(
    valueCheck(
      'production mock mode',
      environment.PUSH_PROVIDER_MODE !== 'mock',
      environment.PUSH_PROVIDER_MODE === 'mock' ? 'mock mode is enabled' : 'disabled',
    ),
  );
  checks.push(
    valueCheck(
      'worker replicas',
      integer(environment.PRODUCTION_WORKER_REPLICAS) >= 2,
      `${String(integer(environment.PRODUCTION_WORKER_REPLICAS))} configured`,
    ),
  );
  checks.push(
    valueCheck(
      'allowed origins',
      nonPlaceholder(environment.ALLOWED_ADMIN_ORIGINS),
      nonPlaceholder(environment.ALLOWED_ADMIN_ORIGINS) ? 'configured' : 'missing or placeholder',
    ),
  );
  checks.push(
    valueCheck(
      'service worker path',
      environment.WEB_PUSH_SERVICE_WORKER_PATH?.startsWith('/') === true,
      environment.WEB_PUSH_SERVICE_WORKER_PATH?.startsWith('/') === true ? 'configured' : 'missing',
    ),
  );
  checks.push(
    valueCheck(
      'service worker scope',
      environment.WEB_PUSH_SERVICE_WORKER_SCOPE?.startsWith('/') === true,
      environment.WEB_PUSH_SERVICE_WORKER_SCOPE?.startsWith('/') === true
        ? 'configured'
        : 'missing',
    ),
  );
  checks.push(
    valueCheck(
      'Firebase secret reference',
      nonPlaceholder(environment.FIREBASE_CREDENTIALS_REFERENCE),
      nonPlaceholder(environment.FIREBASE_CREDENTIALS_REFERENCE) ? 'reference present' : 'missing',
    ),
  );
  checks.push(
    valueCheck(
      'VAPID configuration',
      nonPlaceholder(environment.VAPID_PUBLIC_KEY) &&
        nonPlaceholder(environment.VAPID_PRIVATE_KEY_REFERENCE),
      nonPlaceholder(environment.VAPID_PUBLIC_KEY) &&
        nonPlaceholder(environment.VAPID_PRIVATE_KEY_REFERENCE)
        ? 'public key and mounted secret reference present'
        : 'incomplete',
    ),
  );
  if (
    environment.VAPID_PRIVATE_KEY_REFERENCE &&
    !environment.VAPID_PRIVATE_KEY_REFERENCE.includes('://')
  ) {
    checks.push(
      valueCheck(
        'VAPID secret file',
        await fileExists(environment.VAPID_PRIVATE_KEY_REFERENCE),
        (await fileExists(environment.VAPID_PRIVATE_KEY_REFERENCE)) ? 'mounted' : 'not readable',
      ),
    );
  }
  if (!databaseUrl) {
    checks.push(valueCheck('PostgreSQL', false, 'DATABASE_URL missing'));
  } else {
    const pool = new Pool({ connectionString: databaseUrl, max: 1 });
    try {
      await pool.query('SELECT 1');
      checks.push(valueCheck('PostgreSQL', true, 'reachable'));
      const state = await pool.query<{
        pending_migrations: number;
        outbox_backlog: number;
        outbox_lag_seconds: number;
        dead_letters: number;
        high_security_events: number;
        test_recipients: number;
        provider_errors: number;
        migration_percentage: number;
      }>(
        `SELECT
          (SELECT count(*)::int FROM "_prisma_migrations"
            WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL) pending_migrations,
          (SELECT count(*)::int FROM outbox_events WHERE published_at IS NULL) outbox_backlog,
          COALESCE((SELECT extract(epoch FROM now()-min(occurred_at))::int
            FROM outbox_events WHERE published_at IS NULL),0) outbox_lag_seconds,
          (SELECT count(*)::int FROM dead_letter_items WHERE resolved_at IS NULL) dead_letters,
          (SELECT count(*)::int FROM security_events
            WHERE severity IN ('high','critical') AND acknowledged_at IS NULL) high_security_events,
          (SELECT count(*)::int FROM notification_test_recipients) test_recipients,
          (SELECT count(*)::int FROM provider_configs
            WHERE enabled AND deleted_at IS NULL
              AND (secret_reference IS NULL OR secret_reference ~* '(placeholder|changeme|example)'))
            provider_errors,
          COALESCE((SELECT max(canary_percentage)::int FROM migration_routing_configs
            WHERE environment='production'),0) migration_percentage`,
      );
      const row = state.rows[0];
      if (row) {
        checks.push(
          valueCheck(
            'database migrations',
            row.pending_migrations === 0,
            `${String(row.pending_migrations)} incomplete`,
          ),
        );
        checks.push(
          valueCheck(
            'outbox backlog',
            row.outbox_backlog <= integer(environment.CUTOVER_MAX_OUTBOX_BACKLOG, 100),
            `${String(row.outbox_backlog)} pending`,
          ),
        );
        checks.push(
          valueCheck(
            'outbox lag',
            row.outbox_lag_seconds <= integer(environment.CUTOVER_MAX_OUTBOX_LAG_SECONDS, 10),
            `${String(row.outbox_lag_seconds)} seconds`,
          ),
        );
        checks.push(
          valueCheck(
            'dead letters reviewed',
            row.dead_letters <= integer(environment.CUTOVER_MAX_DEAD_LETTERS, 0),
            `${String(row.dead_letters)} unresolved`,
          ),
        );
        checks.push(
          valueCheck(
            'security events',
            row.high_security_events === 0,
            `${String(row.high_security_events)} unacknowledged high/critical`,
          ),
        );
        checks.push(
          valueCheck(
            'database test recipients',
            row.test_recipients > 0,
            `${String(row.test_recipients)} configured`,
          ),
        );
        checks.push(
          valueCheck(
            'provider references',
            row.provider_errors === 0,
            `${String(row.provider_errors)} invalid`,
          ),
        );
        checks.push(
          valueCheck(
            'migration not at 100%',
            row.migration_percentage < 100,
            `${String(row.migration_percentage)}%`,
          ),
        );
      }
    } catch {
      checks.push(valueCheck('PostgreSQL', false, 'readiness query failed'));
    } finally {
      await pool.end();
    }
  }
  if (!redisUrl) {
    checks.push(valueCheck('Redis', false, 'REDIS_URL missing'));
  } else {
    const redis = createClient({ url: redisUrl });
    redis.on('error', () => undefined);
    try {
      await redis.connect();
      checks.push(valueCheck('Redis', (await redis.ping()) === 'PONG', 'reachable'));
    } catch {
      checks.push(valueCheck('Redis', false, 'unreachable'));
    } finally {
      if (redis.isOpen) await redis.quit();
    }
  }
  for (const [name, url] of [
    ['API readiness', environment.API_READINESS_URL],
    ['worker readiness', environment.WORKER_READINESS_URL],
    ['Admin readiness', environment.ADMIN_READINESS_URL],
  ] as const) {
    checks.push(url ? await health(name, url) : valueCheck(name, false, 'readiness URL missing'));
  }
  checks.push(
    valueCheck(
      'OneSignal rollback access',
      nonPlaceholder(environment.ONESIGNAL_SECRET_REFERENCE),
      nonPlaceholder(environment.ONESIGNAL_SECRET_REFERENCE)
        ? 'external secret reference retained'
        : 'missing',
    ),
  );
  return readinessSnapshot(checks);
}

function flag(environment: NodeJS.ProcessEnv, name: string, label: string): ReadinessCheck {
  return valueCheck(
    label,
    environment[name] === 'true',
    environment[name] === 'true' ? 'verified' : 'not verified',
  );
}

function valueCheck(name: string, passed: boolean, detail: string): ReadinessCheck {
  return { name, required: true, passed, detail };
}

async function health(name: string, url: string): Promise<ReadinessCheck> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return valueCheck(name, response.ok, response.ok ? 'ready' : `HTTP ${String(response.status)}`);
  } catch {
    return valueCheck(name, false, 'unreachable');
  }
}

function nonPlaceholder(value: string | undefined): boolean {
  return Boolean(
    value && value.length >= 8 && !/(placeholder|changeme|example|dummy)/iu.test(value),
  );
}

function integer(value: string | undefined, fallback = 0): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : fallback;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
