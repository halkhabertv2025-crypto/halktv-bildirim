import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AudienceResolver, EngineRuntime } from '../src/engine.js';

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
    expect(await runtime.outbox.publish(10_000)).toBeGreaterThan(0);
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

  it('streams and deduplicates every documented audience target with exclusions', async () => {
    const orgId = randomUUID();
    const creatorId = randomUUID();
    const fcmId = randomUUID();
    const webPushId = randomUUID();
    const stagingFcmId = randomUUID();
    const externalUserId = randomUUID();
    const topicId = randomUUID();
    const segmentId = randomUUID();
    await pool.query(
      `INSERT INTO organizations(id,name,slug,status)
       VALUES($1,'Audience Resolver Test',$2,'active')`,
      [orgId, `resolver-${orgId}`],
    );
    await pool.query(
      `INSERT INTO users(id,organization_id,email,display_name,status,email_verified_at)
       VALUES($1,$2,$3,'Resolver creator','active',now())`,
      [creatorId, orgId, `${creatorId}@example.test`],
    );
    for (const [id, provider, environment] of [
      [fcmId, 'fcm', 'development'],
      [webPushId, 'web_push', 'development'],
      [stagingFcmId, 'fcm', 'staging'],
    ] as const) {
      await pool.query(
        `INSERT INTO provider_configs
          (id,organization_id,provider,name,environment,enabled,project_identifier,config)
         VALUES($1,$2,$3,$4,$5,true,$6,'{}'::jsonb)`,
        [id, orgId, provider, `${provider}-${environment}`, environment, `mock-${id}`],
      );
    }
    await pool.query(
      `INSERT INTO external_users(id,organization_id,external_id)
       VALUES($1,$2,$3)`,
      [externalUserId, orgId, `external-${externalUserId}`],
    );
    await pool.query(
      `INSERT INTO topics(id,organization_id,name,slug)
       VALUES($1,$2,'Breaking news','breaking-news')`,
      [topicId, orgId],
    );
    await pool.query(
      `INSERT INTO segments(id,organization_id,name,slug,rule_tree,created_by_user_id)
       VALUES($1,$2,'Android breaking','android-breaking',$3::jsonb,$4)`,
      [
        segmentId,
        orgId,
        JSON.stringify({
          version: 1,
          operator: 'and',
          rules: [
            { field: 'platform', operator: 'in', value: ['android'] },
            { field: 'topic', operator: 'contains', value: 'breaking-news' },
          ],
        }),
        creatorId,
      ],
    );

    const addSubscription = async (
      platform: 'web' | 'android' | 'ios',
      providerConfigId: string,
      externalId: string | null = null,
      status: 'active' | 'invalid' = 'active',
    ) => {
      const deviceId = randomUUID();
      const subscriptionId = randomUUID();
      await pool.query(
        `INSERT INTO devices
          (id,organization_id,external_user_id,platform,environment,installation_id)
         VALUES($1,$2,$3,$4,'development',$5)`,
        [deviceId, orgId, externalId, platform, `resolver-${deviceId}`],
      );
      if (platform === 'web')
        await pool.query(
          `INSERT INTO push_subscriptions
            (id,organization_id,device_id,provider_config_id,platform,status,endpoint,
             endpoint_fingerprint,p256dh_key,auth_key)
           VALUES($1,$2,$3,$4,'web',$5,$6,$7,'test-p256dh','test-auth')`,
          [
            subscriptionId,
            orgId,
            deviceId,
            providerConfigId,
            status,
            `https://push.example.test/${subscriptionId}`,
            createHash('sha256').update(subscriptionId).digest('hex'),
          ],
        );
      else
        await pool.query(
          `INSERT INTO push_subscriptions
            (id,organization_id,device_id,provider_config_id,platform,status,
             token_ciphertext,token_fingerprint)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            subscriptionId,
            orgId,
            deviceId,
            providerConfigId,
            platform,
            status,
            Buffer.from(`ciphertext-${subscriptionId}`),
            createHash('sha256').update(subscriptionId).digest('hex'),
          ],
        );
      return { deviceId, subscriptionId };
    };
    const topicDevice = await addSubscription('android', fcmId, externalUserId);
    const otherAndroid = await addSubscription('android', fcmId);
    await addSubscription('ios', fcmId);
    await addSubscription('web', webPushId);
    await addSubscription('android', fcmId, null, 'invalid');
    await addSubscription('android', stagingFcmId);
    await pool.query(
      `INSERT INTO device_topics(device_id,topic_id,source,subscribed_at)
       VALUES($1,$2,'test',now())`,
      [topicDevice.deviceId, topicId],
    );
    await pool.query(
      `INSERT INTO notification_test_recipients
        (organization_id,name,device_id,created_by_user_id)
       VALUES($1,'internal',$2,$3)`,
      [orgId, topicDevice.deviceId, creatorId],
    );

    interface TargetFixture {
      readonly type: string;
      readonly include?: boolean;
      readonly platform?: string;
      readonly topicId?: string;
      readonly segmentId?: string;
      readonly deviceId?: string;
      readonly externalUserId?: string;
      readonly value?: Readonly<Record<string, string>>;
    }
    const resolver = new AudienceResolver(pool, 2);
    const resolveTargets = async (targets: readonly TargetFixture[]) => {
      const notificationId = randomUUID();
      await pool.query(
        `INSERT INTO notifications
          (id,organization_id,status,priority,title,body,ttl_seconds,created_by_user_id,
           queued_at,expected_recipient_count)
         VALUES($1,$2,'queued','normal','Audience fixture','Mock only',60,$3,now(),4)`,
        [notificationId, orgId, creatorId],
      );
      for (const target of targets)
        await pool.query(
          `INSERT INTO notification_targets
            (notification_id,target_type,include,platform,topic_id,segment_id,device_id,
             external_user_id,value)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
          [
            notificationId,
            target.type,
            target.include ?? true,
            target.platform ?? null,
            target.topicId ?? null,
            target.segmentId ?? null,
            target.deviceId ?? null,
            target.externalUserId ?? null,
            target.value ? JSON.stringify(target.value) : null,
          ],
        );
      await pool.query(
        `INSERT INTO notification_jobs
          (notification_id,organization_id,job_type,status,priority,scheduled_for)
         VALUES($1,$2,'resolve','pending',50,now())`,
        [notificationId, orgId],
      );
      return resolver.resolve(notificationId);
    };

    expect(await resolveTargets([{ type: 'all' }])).toBe(4);
    expect(await resolveTargets([{ type: 'platform', platform: 'web' }])).toBe(1);
    expect(await resolveTargets([{ type: 'topic', topicId }])).toBe(1);
    expect(await resolveTargets([{ type: 'segment', segmentId }])).toBe(1);
    expect(await resolveTargets([{ type: 'device', deviceId: otherAndroid.deviceId }])).toBe(1);
    expect(await resolveTargets([{ type: 'external_user', externalUserId }])).toBe(1);
    expect(await resolveTargets([{ type: 'test_group', value: { name: 'internal' } }])).toBe(1);
    expect(
      await resolveTargets([{ type: 'all' }, { type: 'device', deviceId: topicDevice.deviceId }]),
    ).toBe(4);
    expect(
      await resolveTargets([
        { type: 'all' },
        { type: 'device', include: false, deviceId: otherAndroid.deviceId },
      ]),
    ).toBe(3);
  }, 15_000);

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
    const attempts = await pool.query<{ count: string; minimum_latency: string | null }>(
      `SELECT count(*)::text AS count,min(latency_ms)::text AS minimum_latency
         FROM delivery_attempts WHERE notification_id=$1`,
      [notificationId],
    );
    expect(attempts.rows[0]?.count).toBe('1');
    expect(Number(attempts.rows[0]?.minimum_latency)).toBeGreaterThanOrEqual(0);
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

  it('cleans invalid subscriptions, honors Retry-After and dead-letters exhausted timeouts', async () => {
    const provider = await pool.query<{ id: string }>(
      `SELECT id FROM provider_configs
        WHERE organization_id=$1 AND provider='fcm' AND environment='development'
          AND deleted_at IS NULL`,
      [organizationId],
    );
    const providerConfigId = String(provider.rows[0]?.id);
    const scenarioSubscriptions: Record<string, string> = {};
    for (const scenario of ['invalid_token', 'throttled', 'timeout'] as const) {
      const deviceId = randomUUID();
      const subscriptionId = randomUUID();
      scenarioSubscriptions[scenario] = subscriptionId;
      const prefix = createHash('sha256').update(`mock:${scenario}`).digest('hex').slice(0, 8);
      await pool.query(
        `INSERT INTO devices(id,organization_id,platform,environment,installation_id)
         VALUES($1,$2,'android','development',$3)`,
        [deviceId, organizationId, `scenario-${scenario}-${deviceId}`],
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
          Buffer.from(`ciphertext-${scenario}`),
          `${prefix}${'0'.repeat(56)}`,
        ],
      );
    }
    const notificationId = randomUUID();
    await pool.query(
      `INSERT INTO notifications
        (id,organization_id,status,priority,title,body,ttl_seconds,created_by_user_id,
         queued_at,expected_recipient_count)
       VALUES($1,$2,'queued','normal','Retry scenarios','Mock only',60,$3,now(),4)`,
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
    expect(await runtime.resolver.resolve(notificationId)).toBe(4);
    const batch = await pool.query<{ id: string }>(
      'SELECT id FROM delivery_batches WHERE notification_id=$1',
      [notificationId],
    );
    const batchId = String(batch.rows[0]?.id);
    for (let attempt = 0; attempt < 5; attempt += 1) await runtime.delivery.deliver(batchId);

    const invalid = await pool.query<{ status: string; invalid_reason: string | null }>(
      'SELECT status,invalid_reason FROM push_subscriptions WHERE id=$1',
      [scenarioSubscriptions.invalid_token],
    );
    expect(invalid.rows[0]).toMatchObject({
      status: 'invalid',
      invalid_reason: 'MOCK_INVALID_TOKEN',
    });
    const result = await pool.query<{
      attempts: string;
      dead_letters: string;
      retry_after: string | null;
      batch_status: string;
    }>(
      `SELECT
        (SELECT count(*)::text FROM delivery_attempts WHERE notification_id=$1) attempts,
        (SELECT count(*)::text FROM dead_letter_items
          WHERE organization_id=$2 AND payload->>'notificationId'=$1::text) dead_letters,
        (SELECT payload->>'delayMs' FROM outbox_events
          WHERE aggregate_id=$3 AND event_type='delivery.batch.retry'
          ORDER BY occurred_at LIMIT 1) retry_after,
        (SELECT status::text FROM delivery_batches WHERE id=$3) batch_status`,
      [notificationId, organizationId, batchId],
    );
    expect(result.rows[0]).toMatchObject({
      attempts: '12',
      dead_letters: '2',
      retry_after: '30000',
      batch_status: 'completed',
    });
    expect(await runtime.finalizer.finalize(notificationId)).toBe('partially_failed');
  });

  it('returns a materially changed audience for renewed recipient confirmation', async () => {
    const notificationId = randomUUID();
    const active = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM push_subscriptions
        WHERE organization_id=$1 AND status='active' AND deleted_at IS NULL`,
      [organizationId],
    );
    const activeCount = Number(active.rows[0]?.count ?? 0);
    await pool.query(
      `INSERT INTO notifications
        (id,organization_id,status,priority,title,body,ttl_seconds,created_by_user_id,
         queued_at,expected_recipient_count)
       VALUES($1,$2,'queued','normal','Audience changed','Mock only',60,$3,now(),$4)`,
      [notificationId, organizationId, userId, activeCount + 1001],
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

    expect(await runtime.resolver.resolve(notificationId)).toBe(activeCount);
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
      final_recipient_count: String(activeCount),
      batches: '0',
      failed_jobs: '1',
      audits: '1',
    });
  });

  it('routes shadow, canary test recipients, and emergency rollback without duplicate delivery', async () => {
    const orgId = randomUUID();
    const creatorId = randomUUID();
    const providerId = randomUUID();
    const deviceId = randomUUID();
    const subscriptionId = randomUUID();
    await pool.query(
      `INSERT INTO organizations(id,name,slug,status)
       VALUES($1,'Migration routing test',$2,'active')`,
      [orgId, `migration-routing-${orgId}`],
    );
    await pool.query(
      `INSERT INTO users(id,organization_id,email,display_name,status,email_verified_at)
       VALUES($1,$2,$3,'Migration creator','active',now())`,
      [creatorId, orgId, `${creatorId}@example.test`],
    );
    await pool.query(
      `INSERT INTO provider_configs
        (id,organization_id,provider,name,environment,enabled,project_identifier,config)
       VALUES($1,$2,'fcm','Migration mock FCM','development',true,'mock-project','{}')`,
      [providerId, orgId],
    );
    await pool.query(
      `INSERT INTO devices
        (id,organization_id,platform,environment,installation_id)
       VALUES($1,$2,'android','development',$3)`,
      [deviceId, orgId, `migration-${deviceId}`],
    );
    await pool.query(
      `INSERT INTO push_subscriptions
        (id,organization_id,device_id,provider_config_id,platform,status,
         token_fingerprint,token_ciphertext)
       VALUES($1,$2,$3,$4,'android','active',$5,decode('010203','hex'))`,
      [
        subscriptionId,
        orgId,
        deviceId,
        providerId,
        createHash('sha256').update(subscriptionId).digest('hex'),
      ],
    );
    await pool.query(
      `INSERT INTO migration_routing_configs
        (organization_id,environment,mode,canary_percentage)
       VALUES($1,'development','shadow',0)`,
      [orgId],
    );

    const createNotification = async (title: string) => {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO notifications
          (id,organization_id,status,priority,title,body,created_by_user_id)
         VALUES($1,$2,'queued','normal',$3,'Synthetic migration body',$4)`,
        [id, orgId, title, creatorId],
      );
      await pool.query(
        `INSERT INTO notification_targets(notification_id,target_type,include)
         VALUES($1,'all',true)`,
        [id],
      );
      return id;
    };
    const resolver = new AudienceResolver(pool, 50);
    const shadowNotificationId = await createNotification('Shadow comparison');
    expect(await resolver.resolve(shadowNotificationId)).toBe(0);
    const shadow = await pool.query<{ provider: string; batches: string }>(
      `SELECT ml.provider,
        (SELECT count(*) FROM delivery_batches WHERE notification_id=$2)::text batches
       FROM migration_send_ledger ml
       WHERE ml.organization_id=$1 AND ml.notification_id=$2`,
      [orgId, shadowNotificationId],
    );
    expect(shadow.rows[0]).toEqual({ provider: 'shadow_only', batches: '0' });

    await pool.query(
      `INSERT INTO notification_test_recipients
        (organization_id,name,device_id,created_by_user_id)
       VALUES($1,'migration-internal',$2,$3)`,
      [orgId, deviceId, creatorId],
    );
    await pool.query(
      `UPDATE migration_routing_configs
          SET mode='canary',canary_percentage=1,version=version+1,updated_at=now()
        WHERE organization_id=$1 AND environment='development'`,
      [orgId],
    );
    const canaryNotificationId = await createNotification('Canary delivery');
    expect(await resolver.resolve(canaryNotificationId)).toBe(1);
    const canary = await pool.query<{ provider: string; total: number }>(
      `SELECT min(provider::text) provider,count(*)::int total
       FROM migration_send_ledger
       WHERE organization_id=$1 AND logical_notification_id=$2`,
      [orgId, canaryNotificationId],
    );
    expect(canary.rows[0]).toEqual({ provider: 'new_platform', total: 1 });

    await pool.query(
      `UPDATE migration_routing_configs
          SET mode='emergency_rollback',canary_percentage=0,emergency_paused=true,
              version=version+1,updated_at=now()
        WHERE organization_id=$1 AND environment='development'`,
      [orgId],
    );
    const rollbackNotificationId = await createNotification('Rollback routing');
    expect(await resolver.resolve(rollbackNotificationId)).toBe(0);
    const rollback = await pool.query<{ provider: string }>(
      `SELECT provider::text provider FROM migration_send_ledger
        WHERE organization_id=$1 AND logical_notification_id=$2`,
      [orgId, rollbackNotificationId],
    );
    expect(rollback.rows[0]?.provider).toBe('legacy_onesignal');
  });
});
