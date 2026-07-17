import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EngineRuntime } from '../src/engine.js';

describe('worker PostgreSQL and BullMQ integration', () => {
  const databaseUrl =
    process.env.DATABASE_URL ?? 'postgresql://pulse_local:pulse_local@127.0.0.1:55432/pulse_local';
  const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379';
  const pool = new Pool({ connectionString: databaseUrl });
  const runtime = new EngineRuntime({
    databaseUrl,
    redisUrl,
    batchSize: 500,
    maxAttempts: 5,
    retryBackoffMs: [0, 5_000, 30_000, 120_000, 600_000],
    resolveConcurrency: 1,
    deliveryConcurrency: 1,
    circuitFailurePercent: 50,
    circuitMinSamples: 100,
    circuitConsecutiveFailures: 20,
    mockScenarioDefault: 'success',
    recipientVariancePercent: 2,
    recipientVarianceAbsolute: 1000,
  });
  const organizationId = randomUUID();
  const userId = randomUUID();

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO organizations(id,name,slug,status) VALUES($1,'Worker Integration',$2,'active')`,
      [organizationId, `worker-${organizationId}`],
    );
    await pool.query(
      `INSERT INTO users(id,organization_id,email,display_name,status,email_verified_at) VALUES($1,$2,$3,'Worker Test','active',now())`,
      [userId, organizationId, `${userId}@example.test`],
    );
  });
  afterAll(async () => {
    await runtime.close();
    await pool.end();
  });

  it('publishes each outbox event once using identifier-only queue data', async () => {
    const eventId = randomUUID();
    const notificationId = randomUUID();
    await pool.query(
      `INSERT INTO outbox_events(id,organization_id,aggregate_type,aggregate_id,event_type,payload) VALUES($1,$2,'notification',$3,'notification.queued',$4::jsonb)`,
      [eventId, organizationId, notificationId, JSON.stringify({ notificationId })],
    );
    expect(await runtime.outbox.publish()).toBeGreaterThan(0);
    const job = await runtime.queues.get('notification.resolve').getJob(`outbox-${eventId}`);
    expect(job?.data).toEqual({ notificationId, outboxEventId: eventId });
    expect(await runtime.outbox.publish()).toBe(0);
    expect(
      (
        await pool.query<{ published_at: Date | null }>(
          'SELECT published_at FROM outbox_events WHERE id=$1',
          [eventId],
        )
      ).rows[0]?.published_at,
    ).toBeInstanceOf(Date);
    await job?.remove();
  });

  it('claims due schedules and records state, job, audit and outbox atomically', async () => {
    const notificationId = randomUUID();
    await pool.query(
      `INSERT INTO notifications(id,organization_id,status,priority,title,body,ttl_seconds,created_by_user_id,scheduled_at) VALUES($1,$2,'scheduled','normal','Scheduled test','Mock only',60,$3,now()-interval '1 minute')`,
      [notificationId, organizationId, userId],
    );
    await pool.query(
      `INSERT INTO notification_jobs(notification_id,organization_id,job_type,status,priority,scheduled_for) VALUES($1,$2,'schedule','pending',50,now()-interval '1 minute')`,
      [notificationId, organizationId],
    );
    expect(await runtime.scheduler.enqueueDue()).toBeGreaterThan(0);
    const result = await pool.query<{
      status: string;
      jobs: string;
      audits: string;
      events: string;
    }>(
      `SELECT n.status,(SELECT count(*) FROM notification_jobs WHERE notification_id=n.id AND job_type='resolve')::text jobs,(SELECT count(*) FROM audit_logs WHERE resource_id=n.id AND action='notification.queued')::text audits,(SELECT count(*) FROM outbox_events WHERE aggregate_id=n.id AND event_type='notification.queued')::text events FROM notifications n WHERE n.id=$1`,
      [notificationId],
    );
    expect(result.rows[0]).toMatchObject({ status: 'queued', jobs: '1', audits: '1', events: '1' });
  });

  it('persists exact batch membership and processes a mock delivery idempotently', async () => {
    const providerConfigId = randomUUID();
    const deviceId = randomUUID();
    const subscriptionId = randomUUID();
    const notificationId = randomUUID();
    const fingerprint = createHash('sha256').update(subscriptionId).digest('hex');
    await pool.query(
      `INSERT INTO provider_configs
        (id,organization_id,provider,name,environment,enabled,project_identifier,config)
       VALUES($1,$2,'fcm','Worker mock FCM','development',true,'mock-project','{}'::jsonb)`,
      [providerConfigId, organizationId],
    );
    await pool.query(
      `INSERT INTO devices(id,organization_id,platform,environment,installation_id)
       VALUES($1,$2,'android','development',$3)`,
      [deviceId, organizationId, `installation-${deviceId}`],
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
        Buffer.from('ciphertext'),
        fingerprint,
      ],
    );
    await pool.query(
      `INSERT INTO notifications
        (id,organization_id,status,priority,title,body,ttl_seconds,created_by_user_id,
         queued_at,expected_recipient_count)
       VALUES($1,$2,'queued','normal','Durable batch','Mock only',60,$3,now(),1)`,
      [notificationId, organizationId, userId],
    );
    await pool.query(
      `INSERT INTO notification_targets(notification_id,target_type,include)
       VALUES($1,'all',true)`,
      [notificationId],
    );
    await pool.query(
      `INSERT INTO notification_jobs
        (notification_id,organization_id,job_type,status,priority,scheduled_for)
       VALUES($1,$2,'resolve','pending',50,now())`,
      [notificationId, organizationId],
    );

    expect(await runtime.resolver.resolve(notificationId)).toBe(1);
    const batch = await pool.query<{ id: string; checksum: string }>(
      'SELECT id,checksum FROM delivery_batches WHERE notification_id=$1',
      [notificationId],
    );
    expect(batch.rows).toHaveLength(1);
    const batchId = batch.rows[0]?.id;
    expect(batchId).toBeTypeOf('string');
    expect(
      (
        await pool.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM delivery_batch_recipients WHERE delivery_batch_id=$1',
          [batchId],
        )
      ).rows[0]?.count,
    ).toBe('1');

    await runtime.delivery.deliver(String(batchId));
    await runtime.delivery.deliver(String(batchId));
    expect(
      (
        await pool.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM delivery_attempts WHERE notification_id=$1',
          [notificationId],
        )
      ).rows[0]?.count,
    ).toBe('1');
    expect(await runtime.finalizer.finalize(notificationId)).toBe('completed');
    await runtime.metrics.aggregate(notificationId);
    expect(
      (
        await pool.query<{ accepted_count: string }>(
          'SELECT accepted_count::text FROM notification_metrics_daily WHERE notification_id=$1',
          [notificationId],
        )
      ).rows[0]?.accepted_count,
    ).toBe('1');
  });

  it('returns a materially changed audience for renewed recipient confirmation', async () => {
    const notificationId = randomUUID();
    await pool.query(
      `INSERT INTO notifications
        (id,organization_id,status,priority,title,body,ttl_seconds,created_by_user_id,
         queued_at,expected_recipient_count)
       VALUES($1,$2,'queued','normal','Audience changed','Mock only',60,$3,now(),1002)`,
      [notificationId, organizationId, userId],
    );
    await pool.query(
      `INSERT INTO notification_targets(notification_id,target_type,include)
       VALUES($1,'all',true)`,
      [notificationId],
    );
    await pool.query(
      `INSERT INTO notification_jobs
        (notification_id,organization_id,job_type,status,priority,scheduled_for)
       VALUES($1,$2,'resolve','pending',50,now())`,
      [notificationId, organizationId],
    );

    expect(await runtime.resolver.resolve(notificationId)).toBe(1);
    const result = await pool.query<{
      status: string;
      final_recipient_count: string;
      batches: string;
      failed_jobs: string;
      audits: string;
    }>(
      `SELECT n.status,n.final_recipient_count::text,
        (SELECT count(*)::text FROM delivery_batches WHERE notification_id=n.id) batches,
        (SELECT count(*)::text FROM notification_jobs
          WHERE notification_id=n.id AND status='failed'
            AND last_error_code='RECIPIENT_COUNT_CHANGED') failed_jobs,
        (SELECT count(*)::text FROM audit_logs
          WHERE resource_id=n.id AND action='notification.recipient_confirmation_required') audits
       FROM notifications n WHERE n.id=$1`,
      [notificationId],
    );
    expect(result.rows[0]).toMatchObject({
      status: 'draft',
      final_recipient_count: '1',
      batches: '0',
      failed_jobs: '1',
      audits: '1',
    });
  });
});
