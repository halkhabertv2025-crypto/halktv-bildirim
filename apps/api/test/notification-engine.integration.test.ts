import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseService } from '../src/auth/database.service.js';
import type { PermissionContext } from '../src/auth/auth.types.js';
import { NotificationService } from '../src/notifications/notification.service.js';
import { NotificationError } from '../src/notifications/notification.types.js';
import { createAuthTestConfig } from './auth-test-helpers.js';

describe('notification engine integration', () => {
  const config = createAuthTestConfig();
  const setup = new Pool({ connectionString: config.DATABASE_URL });
  const database = new DatabaseService(config);
  const service = new NotificationService(database, config);
  const organizationId = randomUUID();
  const creatorId = randomUUID();
  const approverId = randomUUID();
  const context = (userId = creatorId) => ({
    actor: {
      actorType: 'user',
      userId,
      organizationId,
      sessionId: randomUUID(),
      roles: ['owner'],
      permissions: new Set([
        'notifications.read',
        'notifications.create',
        'notifications.approve',
        'notifications.send',
        'notifications.cancel',
      ]),
      mfaAuthenticatedAt: new Date(),
      amr: ['pwd', 'otp'],
      authTime: Math.floor(Date.now() / 1000),
    } satisfies PermissionContext,
    metadata: {
      requestId: randomUUID(),
      ipAddress: '127.0.0.1',
      userAgent: 'notification-engine-test',
    },
  });
  const input = (title = 'Integration notification') => ({
    title,
    body: 'Safe mock delivery body',
    priority: 'normal',
    ttlSeconds: 60,
    locale: 'tr-TR',
    customData: { test: true },
    targets: [{ type: 'all' }],
  });

  beforeAll(async () => {
    await setup.query(
      `INSERT INTO organizations(id,name,slug,status) VALUES($1,'Notification Engine Test',$2,'active')`,
      [organizationId, `engine-${organizationId}`],
    );
    await setup.query(
      `INSERT INTO organization_settings(organization_id,require_approval_over_recipient_count,breaking_news_requires_approval) VALUES($1,50000,true)`,
      [organizationId],
    );
    for (const [id, name] of [
      [creatorId, 'Creator'],
      [approverId, 'Approver'],
    ] as const) {
      await setup.query(
        `INSERT INTO users(id,organization_id,email,display_name,status,email_verified_at) VALUES($1,$2,$3,$4,'active',now())`,
        [id, organizationId, `${id}@example.test`, name],
      );
    }
  });

  afterAll(async () => {
    await database.onModuleDestroy();
    await setup.end();
  });

  it('creates transactionally and replays the same idempotency response', async () => {
    const key = `create-${randomUUID()}`;
    const first = await service.create(input(), key, context());
    const replay = await service.create(input(), key, context());
    expect(replay.id).toBe(first.id);
    const history = await setup.query<{ audits: string; events: string }>(
      `SELECT (SELECT count(*) FROM audit_logs WHERE resource_id=$1)::text audits,(SELECT count(*) FROM outbox_events WHERE aggregate_id=$1)::text events`,
      [first.id],
    );
    expect(history.rows[0]).toMatchObject({ audits: '1', events: '1' });
    await expect(service.create(input('Changed'), key, context())).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
      statusCode: 409,
    });
  });

  it('enforces optimistic locking and invalidates an approval when edited', async () => {
    const created = await service.create(input(), `create-${randomUUID()}`, context());
    const submitted = await service.submitApproval(String(created.id), context());
    const approved = await service.decide(
      String(created.id),
      true,
      'reviewed',
      context(approverId),
    );
    expect(approved.status).toBe('approved');
    const edited = await service.update(
      String(created.id),
      { title: 'Edited after approval' },
      `"version-${String(approved.version)}"`,
      context(),
    );
    expect(edited).toMatchObject({ status: 'draft', approvedByUserId: null });
    await expect(
      service.update(
        String(created.id),
        { title: 'stale' },
        `"version-${String(submitted.version)}"`,
        context(),
      ),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });

  it('prevents self approval for breaking news', async () => {
    const created = await service.create(
      { ...input(), priority: 'breaking' },
      `create-${randomUUID()}`,
      context(),
    );
    await service.submitApproval(String(created.id), context());
    await expect(
      service.decide(String(created.id), true, undefined, context()),
    ).rejects.toBeInstanceOf(NotificationError);
    await expect(
      service.decide(String(created.id), true, undefined, context()),
    ).rejects.toMatchObject({ code: 'DUAL_CONTROL_REQUIRED' });
  });

  it('queues and cancels using durable jobs, audit and outbox records', async () => {
    const created = await service.create(input(), `create-${randomUUID()}`, context());
    const queued = await service.send(
      String(created.id),
      { expectedRecipientCount: 0, notificationVersion: Number(created.version) },
      `send-${randomUUID()}`,
      context(),
    );
    expect(queued.status).toBe('queued');
    const cancelled = await service.cancel(String(created.id), 'editor correction', context());
    expect(cancelled.status).toBe('cancelled');
    const job = await setup.query<{ status: string }>(
      'SELECT status FROM notification_jobs WHERE id=$1',
      [String(queued.jobId)],
    );
    expect(job.rows[0]?.status).toBe('cancelled');
  });

  it('rejects an approval and schedules a separate notification durably', async () => {
    const rejectedDraft = await service.create(input(), `create-${randomUUID()}`, context());
    await service.submitApproval(String(rejectedDraft.id), context());
    const rejected = await service.decide(
      String(rejectedDraft.id),
      false,
      'Needs revision',
      context(approverId),
    );
    expect(rejected).toMatchObject({ status: 'draft', approvedByUserId: null });

    const scheduledDraft = await service.create(input(), `create-${randomUUID()}`, context());
    const scheduled = await service.schedule(
      String(scheduledDraft.id),
      {
        expectedRecipientCount: 0,
        notificationVersion: Number(scheduledDraft.version),
        scheduledAt: new Date(Date.now() + 60_000).toISOString(),
      },
      `schedule-${randomUUID()}`,
      context(),
    );
    expect(scheduled.status).toBe('scheduled');
    const durable = await setup.query<{ jobs: string; audits: string; events: string }>(
      `SELECT
        (SELECT count(*)::text FROM notification_jobs
          WHERE notification_id=$1 AND job_type='schedule' AND status='pending') jobs,
        (SELECT count(*)::text FROM audit_logs
          WHERE resource_id=$1 AND action='notification.scheduled') audits,
        (SELECT count(*)::text FROM outbox_events
          WHERE aggregate_id=$1 AND event_type='notification.scheduled') events`,
      [scheduledDraft.id],
    );
    expect(durable.rows[0]).toMatchObject({ jobs: '1', audits: '1', events: '1' });
  });
});
