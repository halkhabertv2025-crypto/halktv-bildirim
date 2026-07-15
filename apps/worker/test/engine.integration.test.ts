import { randomUUID } from 'node:crypto';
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
    resolveConcurrency: 1,
    deliveryConcurrency: 1,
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
});
