import { config as loadEnv } from 'dotenv';
import { Pool } from 'pg';
import { validateProviderTestCommand } from './providers.js';

loadEnv({ quiet: true });

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const provider = process.argv[2];
  const subscriptionId = argument('--subscription-id');
  const confirmation = argument('--confirm');
  const command = {
    provider,
    subscriptionId,
    confirmation,
    nodeEnvironment: process.env.NODE_ENV,
    testMode: process.env.PROVIDER_TEST_MODE,
  };
  validateProviderTestCommand(command);
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const target = await client.query<{
        organization_id: string;
        provider_config_id: string;
      }>(
        `SELECT ps.organization_id,ps.provider_config_id
           FROM push_subscriptions ps
           JOIN provider_configs pc ON pc.id=ps.provider_config_id
          WHERE ps.id=$1 AND ps.status='active' AND ps.deleted_at IS NULL
            AND pc.provider=$2 AND pc.enabled AND pc.deleted_at IS NULL
            AND EXISTS(
              SELECT 1 FROM notification_test_recipients tr
               WHERE tr.organization_id=ps.organization_id AND tr.device_id=ps.device_id)
          FOR UPDATE`,
        [command.subscriptionId, command.provider],
      );
      const row = target.rows[0];
      if (!row) throw new Error('Explicit test subscription is unavailable or not marked test.');
      await client.query(
        `INSERT INTO outbox_events
          (organization_id,aggregate_type,aggregate_id,event_type,payload)
         VALUES($1,'provider_config',$2,'provider.test_requested',$3::jsonb)`,
        [
          row.organization_id,
          row.provider_config_id,
          JSON.stringify({
            providerConfigId: row.provider_config_id,
            subscriptionId: command.subscriptionId,
          }),
        ],
      );
      await client.query(
        `INSERT INTO audit_logs
          (organization_id,actor_type,action,resource_type,resource_id,metadata)
         VALUES($1,'system','provider.smoke_test_requested','provider_config',$2,$3::jsonb)`,
        [
          row.organization_id,
          row.provider_config_id,
          JSON.stringify({
            subscriptionId: command.subscriptionId,
            recipientCount: 1,
            provider: command.provider,
          }),
        ],
      );
      await client.query('COMMIT');
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Provider smoke test failed.';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
