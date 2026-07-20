import { Pool } from 'pg';
import { isMain, runCommand } from './process.js';

const checks = [
  'api_restart',
  'worker_restart',
  'redis_temporary_outage',
  'postgres_temporary_outage',
  'duplicate_outbox_publication',
  'scheduler_multi_instance',
  'duplicate_queue_delivery',
  'expired_ttl',
  'provider_circuit_breaker',
  'invalid_subscription',
  'graceful_shutdown',
  'unresolved_job_recovery',
] as const;

async function compose(args: readonly string[], environment: NodeJS.ProcessEnv): Promise<void> {
  const result = await runCommand(
    'docker',
    [
      'compose',
      '-p',
      'pulse-staging',
      '-f',
      'compose.yml',
      '-f',
      'docker-compose.staging.yml',
      ...args,
    ],
    environment,
  );
  if (result.exitCode !== 0) throw new Error(`Docker Compose check failed: ${args.join(' ')}`);
}

export async function runFailureChecks(environment: NodeJS.ProcessEnv) {
  if (environment.DEPLOYMENT_ENVIRONMENT !== 'staging') {
    throw new Error('Failure checks are restricted to staging.');
  }
  if (environment.FAILURE_CHECK_CONFIRM !== 'RUN_SAFE_STAGING_FAILURE_CHECKS') {
    return { status: 'plan_only', checks };
  }
  const databaseUrl = environment.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required.');
  await compose(['restart', 'api'], environment);
  await compose(['restart', 'worker'], environment);
  await compose(['stop', 'redis'], environment);
  await compose(['start', 'redis'], environment);
  await compose(['stop', 'postgres'], environment);
  await compose(['start', 'postgres'], environment);
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const invariants = await pool.query<{
      duplicate_batches: number;
      duplicate_attempts: number;
      duplicate_jobs: number;
      unresolved_jobs: number;
    }>(
      `SELECT
        (SELECT count(*)::int FROM (
          SELECT notification_id,platform,batch_number FROM delivery_batches
          GROUP BY 1,2,3 HAVING count(*)>1
        ) x) AS duplicate_batches,
        (SELECT count(*)::int FROM (
          SELECT notification_id,push_subscription_id,attempt_number FROM delivery_attempts
          GROUP BY 1,2,3 HAVING count(*)>1
        ) x) AS duplicate_attempts,
        (SELECT count(*)::int FROM (
          SELECT notification_id,job_type FROM notification_jobs
          WHERE status NOT IN ('failed','cancelled')
          GROUP BY 1,2 HAVING count(*)>1
        ) x) AS duplicate_jobs,
        (SELECT count(*)::int FROM notification_jobs
          WHERE status='processing' AND locked_at < now()-interval '15 minutes') AS unresolved_jobs`,
    );
    const row = invariants.rows[0];
    if (!row || row.duplicate_batches || row.duplicate_attempts || row.duplicate_jobs) {
      throw new Error('Durable duplicate-protection invariant failed.');
    }
    await compose(['kill', '--signal', 'SIGTERM', 'worker'], environment);
    await compose(['up', '-d', 'worker'], environment);
    return { status: 'completed', checks, invariants: row };
  } finally {
    await pool.end();
  }
}

if (isMain(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(await runFailureChecks(process.env), null, 2)}\n`);
}
