import { createHash } from 'node:crypto';
import { Queue, Worker, type Job } from 'bullmq';
import {
  CircuitBreaker,
  exceedsRecipientVariance,
  finalNotificationStatus,
  isNotificationExpired,
  MockPushProvider,
  NOTIFICATION_PRIORITY,
  NOTIFICATION_QUEUES,
  notificationBatchChecksum,
  retryDelayMs,
  SensitiveValueCipher,
  signNotificationEventToken,
  type NotificationQueue,
  type MockScenario,
  type PushProvider,
} from '@pulse/shared';
import { Pool } from 'pg';
import {
  MountedFileProviderSecretResolver,
  ProviderAdapterFactory,
  type ProviderConfigRecord,
} from './providers.js';

export interface EngineConfig {
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly batchSize: number;
  readonly maxAttempts: number;
  readonly retryBackoffMs: readonly number[];
  readonly resolveConcurrency: number;
  readonly deliveryConcurrency: number;
  readonly circuitFailurePercent: number;
  readonly circuitMinSamples: number;
  readonly circuitConsecutiveFailures: number;
  readonly mockScenarioDefault: MockScenario;
  readonly recipientVariancePercent: number;
  readonly recipientVarianceAbsolute: number;
  readonly providerMode?: 'mock' | 'real';
  readonly providerMaximumConcurrency?: number;
  readonly subscriptionEncryptionKey?: string;
  readonly notificationEventHmacSecret?: string;
  readonly notificationEventTokenTtlSeconds?: number;
}

interface RoutedAudienceRecipient {
  readonly id: string;
  readonly platform: 'web' | 'android' | 'ios';
  readonly provider_config_id: string;
  readonly environment: 'development' | 'staging' | 'production';
  readonly identity_fingerprint: string;
  readonly cohort_bucket: number;
  readonly cohort_percentage: number;
  readonly migration_provider: 'legacy_onesignal' | 'new_platform' | 'shadow_only';
  readonly migration_enabled: boolean;
}

function redisConnection(url: string) {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 6379),
    password: parsed.password || undefined,
  };
}

function retryableProviderCode(code: string | null): boolean {
  if (!code) return false;
  return (
    code === 'MOCK_UNAVAILABLE' ||
    code === 'FCM_NETWORK_OR_UNKNOWN' ||
    code === 'WEB_PUSH_NETWORK_ERROR' ||
    code.startsWith('WEB_PUSH_HTTP_5') ||
    code.includes('UNAVAILABLE') ||
    code.includes('INTERNAL_ERROR')
  );
}

export class QueueRegistry {
  private readonly queues = new Map<NotificationQueue, Queue>();
  public constructor(redisUrl: string) {
    const connection = redisConnection(redisUrl);
    for (const name of NOTIFICATION_QUEUES) this.queues.set(name, new Queue(name, { connection }));
  }
  public get(name: NotificationQueue): Queue {
    const queue = this.queues.get(name);
    if (!queue) throw new Error(`Unknown queue: ${name}`);
    return queue;
  }
  public async ready(): Promise<boolean> {
    try {
      await Promise.all([...this.queues.values()].map((queue) => queue.waitUntilReady()));
      return this.queues.size === NOTIFICATION_QUEUES.length;
    } catch {
      return false;
    }
  }
  public async counts() {
    return Promise.all(
      [...this.queues.values()].map(async (queue) => ({
        name: queue.name,
        counts: await queue.getJobCounts('waiting', 'active', 'delayed', 'failed'),
      })),
    );
  }
  public async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
  }
}

export class OutboxPublisher {
  public constructor(
    private readonly pool: Pool,
    private readonly queues: QueueRegistry,
  ) {}
  public async publish(limit = 100): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const events = await client.query<{
        id: string;
        event_type: string;
        aggregate_id: string;
        payload: Record<string, unknown>;
      }>(
        `SELECT id,event_type,aggregate_id,payload FROM outbox_events
          WHERE published_at IS NULL ORDER BY occurred_at FOR UPDATE SKIP LOCKED LIMIT $1`,
        [limit],
      );
      for (const event of events.rows) {
        const queueName = this.queueFor(event.event_type, event.payload);
        if (queueName) {
          const data = Object.fromEntries(
            ['notificationId', 'batchId', 'deadLetterId']
              .filter((key) => typeof event.payload[key] === 'string')
              .map((key) => [key, event.payload[key]]),
          );
          await this.queues.get(queueName).add(
            event.event_type,
            { ...data, outboxEventId: event.id },
            {
              jobId: `outbox-${event.id}`,
              delay: typeof event.payload.delayMs === 'number' ? event.payload.delayMs : 0,
              removeOnComplete: 1000,
              removeOnFail: false,
            },
          );
        }
        await client.query(
          `UPDATE outbox_events SET published_at=now(),attempts=attempts+1,last_error=NULL WHERE id=$1`,
          [event.id],
        );
      }
      await client.query('COMMIT');
      return events.rowCount ?? 0;
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  private queueFor(
    eventType: string,
    payload: Readonly<Record<string, unknown>>,
  ): NotificationQueue | null {
    if (eventType === 'notification.queued') return 'notification.resolve';
    if (eventType === 'notification.test_send_requested') return 'notification.resolve';
    if (eventType === 'provider.test_requested') return 'notification.resolve';
    if (eventType === 'notification.finalize_requested') return 'notification.finalize';
    if (eventType === 'notification.metrics_requested') return 'notification.metrics';
    if (eventType === 'delivery.batch.ready' || eventType === 'delivery.batch.retry')
      return payload.platform === 'web'
        ? 'notification.deliver.webpush'
        : 'notification.deliver.fcm';
    if (eventType === 'notification.cancelled') return 'notification.finalize';
    if (eventType.startsWith('webhook.')) return 'webhook.deliver';
    if (eventType === 'deadletter.recovery_requested') return 'deadletter.recovery';
    return null;
  }
}

export class Scheduler {
  public constructor(private readonly pool: Pool) {}
  public async enqueueDue(limit = 100): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const due = await client.query<{
        id: string;
        organization_id: string;
        priority: keyof typeof NOTIFICATION_PRIORITY;
      }>(
        `SELECT id,organization_id,priority FROM notifications WHERE status='scheduled' AND scheduled_at<=now() ORDER BY scheduled_at FOR UPDATE SKIP LOCKED LIMIT $1`,
        [limit],
      );
      for (const row of due.rows) {
        await client.query(
          `UPDATE notifications SET status='queued',queued_at=now(),version=version+1,updated_at=now() WHERE id=$1`,
          [row.id],
        );
        await client.query(
          `UPDATE notification_jobs SET status='completed',completed_at=now(),updated_at=now() WHERE notification_id=$1 AND job_type='schedule' AND status IN ('pending','queued')`,
          [row.id],
        );
        await client.query(
          `INSERT INTO notification_jobs(notification_id,organization_id,job_type,status,priority,scheduled_for,max_attempts) VALUES($1,$2,'resolve','pending',$3,now(),5) ON CONFLICT DO NOTHING`,
          [row.id, row.organization_id, NOTIFICATION_PRIORITY[row.priority]],
        );
        await client.query(
          `INSERT INTO outbox_events(organization_id,aggregate_type,aggregate_id,event_type,payload) VALUES($1,'notification',$2,'notification.queued',$3::jsonb)`,
          [
            row.organization_id,
            row.id,
            JSON.stringify({ notificationId: row.id, source: 'scheduler' }),
          ],
        );
        await client.query(
          `INSERT INTO audit_logs(organization_id,actor_type,action,resource_type,resource_id,metadata)
           VALUES($1,'system','notification.queued','notification',$2,$3::jsonb)`,
          [row.organization_id, row.id, JSON.stringify({ source: 'scheduler' })],
        );
      }
      await client.query('COMMIT');
      return due.rowCount ?? 0;
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

export class AudienceResolver {
  public constructor(
    private readonly pool: Pool,
    private readonly batchSize = 500,
    private readonly recipientVarianceAbsolute = 1000,
    private readonly recipientVariancePercent = 2,
  ) {}
  public async resolve(notificationId: string): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const notification = await client.query<{
        organization_id: string;
        priority: keyof typeof NOTIFICATION_PRIORITY;
        status: string;
        expected_recipient_count: string | null;
        approved_at: Date | null;
      }>(
        `SELECT organization_id,priority,status,expected_recipient_count::text,approved_at
           FROM notifications WHERE id=$1 FOR UPDATE`,
        [notificationId],
      );
      const item = notification.rows[0];
      if (!item || !['queued', 'sending'].includes(item.status)) {
        await client.query('ROLLBACK');
        return 0;
      }
      await client.query(
        `UPDATE notifications SET status='sending',send_started_at=COALESCE(send_started_at,now()),updated_at=now() WHERE id=$1`,
        [notificationId],
      );
      await client.query(
        `INSERT INTO audit_logs(organization_id,actor_type,action,resource_type,resource_id,metadata)
         VALUES($1,'system','notification.sending','notification',$2,'{}'::jsonb)`,
        [item.organization_id, notificationId],
      );
      await client.query(
        `INSERT INTO outbox_events(organization_id,aggregate_type,aggregate_id,event_type,payload)
         VALUES($1,'notification',$2,'notification.sending',$3::jsonb)`,
        [item.organization_id, notificationId, JSON.stringify({ notificationId })],
      );
      let cursor = '00000000-0000-0000-0000-000000000000';
      let recipientCount = 0;
      let evaluatedRecipientCount = 0;
      let legacyRecipientCount = 0;
      let shadowRecipientCount = 0;
      const batchNumbers: Record<'web' | 'android' | 'ios', number> = {
        web: 0,
        android: 0,
        ios: 0,
      };
      for (;;) {
        const page = await client.query<RoutedAudienceRecipient>(this.audienceSql(), [
          item.organization_id,
          notificationId,
          cursor,
          this.batchSize,
        ]);
        if (page.rows.length === 0) break;
        const lastRecipient = page.rows.at(-1);
        if (!lastRecipient) break;
        cursor = lastRecipient.id;
        evaluatedRecipientCount += page.rows.length;
        const routedRows: RoutedAudienceRecipient[] = [];
        for (const recipient of page.rows) {
          const deduplicationKey = createHash('sha256')
            .update(`${item.organization_id}:${notificationId}:${recipient.identity_fingerprint}`)
            .digest('hex');
          if (recipient.migration_enabled) {
            await client.query(
              `INSERT INTO migration_send_ledger
              (organization_id,environment,notification_id,push_subscription_id,
               identity_fingerprint,logical_notification_id,deduplication_key,provider,
               cohort_percentage,cohort_bucket,status)
             VALUES($1,$2,$3,$4,$5,$3,$6,$7,$8,$9,'assigned')
             ON CONFLICT(organization_id,logical_notification_id,identity_fingerprint)
             DO NOTHING`,
              [
                item.organization_id,
                recipient.environment,
                notificationId,
                recipient.id,
                recipient.identity_fingerprint,
                deduplicationKey,
                recipient.migration_provider,
                recipient.cohort_percentage,
                recipient.cohort_bucket,
              ],
            );
          }
          if (recipient.migration_provider === 'new_platform') routedRows.push(recipient);
          else if (recipient.migration_provider === 'legacy_onesignal') legacyRecipientCount += 1;
          else shadowRecipientCount += 1;
        }
        recipientCount += routedRows.length;
        const groups = new Map<string, RoutedAudienceRecipient[]>();
        for (const recipient of routedRows) {
          const key = `${recipient.platform}:${recipient.provider_config_id}`;
          const group = groups.get(key) ?? [];
          group.push(recipient);
          groups.set(key, group);
        }
        for (const rows of groups.values()) {
          const firstRecipient = rows[0];
          if (!firstRecipient) continue;
          const platform = firstRecipient.platform;
          batchNumbers[platform] += 1;
          const batchNumber = batchNumbers[platform];
          const checksum = notificationBatchChecksum(
            notificationId,
            rows.map((row) => row.id),
          );
          const batch = await client.query<{ id: string }>(
            `INSERT INTO delivery_batches(notification_id,provider_config_id,platform,batch_number,recipient_count,status,checksum) VALUES($1,$2,$3,$4,$5,'pending',$6) ON CONFLICT(notification_id,platform,batch_number) DO UPDATE SET checksum=EXCLUDED.checksum WHERE delivery_batches.status IN ('failed','cancelled') RETURNING id`,
            [
              notificationId,
              firstRecipient.provider_config_id,
              platform,
              batchNumber,
              rows.length,
              checksum,
            ],
          );
          const batchRow = batch.rows[0];
          if (batchRow) {
            for (const recipient of rows) {
              await client.query(
                `INSERT INTO delivery_batch_recipients
                  (delivery_batch_id,notification_id,organization_id,push_subscription_id)
                 VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
                [batchRow.id, notificationId, item.organization_id, recipient.id],
              );
            }
            const queueJobId = `batch-${batchRow.id}`;
            await client.query(
              `UPDATE delivery_batches SET queue_job_id=$2,status='queued',updated_at=now() WHERE id=$1`,
              [batchRow.id, queueJobId],
            );
            await client.query(
              `INSERT INTO outbox_events(organization_id,aggregate_type,aggregate_id,event_type,payload)
             VALUES($1,'delivery_batch',$2,'delivery.batch.ready',$3::jsonb)`,
              [
                item.organization_id,
                batchRow.id,
                JSON.stringify({ batchId: batchRow.id, notificationId, platform }),
              ],
            );
          }
        }
      }
      const expectedRecipientCount =
        item.expected_recipient_count === null ? null : Number(item.expected_recipient_count);
      if (
        expectedRecipientCount !== null &&
        exceedsRecipientVariance(
          expectedRecipientCount,
          evaluatedRecipientCount,
          this.recipientVarianceAbsolute,
          this.recipientVariancePercent,
        )
      ) {
        await client.query(
          `DELETE FROM outbox_events oe USING delivery_batches db
            WHERE oe.aggregate_type='delivery_batch' AND oe.aggregate_id=db.id
              AND db.notification_id=$1 AND oe.published_at IS NULL`,
          [notificationId],
        );
        await client.query('DELETE FROM delivery_batches WHERE notification_id=$1', [
          notificationId,
        ]);
        const restoredStatus = item.approved_at ? 'approved' : 'draft';
        await client.query(
          `UPDATE notifications SET status=$2,final_recipient_count=$3,queued_at=NULL,
             send_started_at=NULL,version=version+1,updated_at=now() WHERE id=$1`,
          [notificationId, restoredStatus, recipientCount],
        );
        await client.query(
          `UPDATE notification_jobs SET status='failed',completed_at=now(),
             last_error_code='RECIPIENT_COUNT_CHANGED',
             last_error_message='Audience changed beyond the confirmed threshold',updated_at=now()
            WHERE notification_id=$1 AND job_type='resolve'
              AND status IN ('pending','queued','processing')`,
          [notificationId],
        );
        await client.query(
          `INSERT INTO audit_logs(organization_id,actor_type,action,resource_type,resource_id,metadata)
           VALUES($1,'system','notification.recipient_confirmation_required','notification',$2,$3::jsonb)`,
          [
            item.organization_id,
            notificationId,
            JSON.stringify({
              expectedRecipientCount,
              evaluatedRecipientCount,
              newPlatformRecipientCount: recipientCount,
            }),
          ],
        );
        await client.query(
          `INSERT INTO outbox_events(organization_id,aggregate_type,aggregate_id,event_type,payload)
           VALUES($1,'notification',$2,'notification.recipient_confirmation_required',$3::jsonb)`,
          [
            item.organization_id,
            notificationId,
            JSON.stringify({
              notificationId,
              expectedRecipientCount,
              finalRecipientCount: evaluatedRecipientCount,
            }),
          ],
        );
        await client.query('COMMIT');
        return recipientCount;
      }
      await client.query(
        `UPDATE notifications SET final_recipient_count=$2,updated_at=now() WHERE id=$1`,
        [notificationId, recipientCount],
      );
      await client.query(
        `INSERT INTO audit_logs
          (organization_id,actor_type,action,resource_type,resource_id,metadata)
         VALUES($1,'system','migration.audience.routed','notification',$2,$3::jsonb)`,
        [
          item.organization_id,
          notificationId,
          JSON.stringify({
            evaluatedRecipientCount,
            newPlatformRecipientCount: recipientCount,
            legacyRecipientCount,
            shadowRecipientCount,
          }),
        ],
      );
      await client.query(
        `UPDATE notification_jobs SET status='completed',completed_at=now(),updated_at=now() WHERE notification_id=$1 AND job_type='resolve' AND status IN ('pending','queued','processing')`,
        [notificationId],
      );
      if (recipientCount === 0)
        await client.query(
          `INSERT INTO outbox_events(organization_id,aggregate_type,aggregate_id,event_type,payload)
           VALUES($1,'notification',$2,'notification.finalize_requested',$3::jsonb)`,
          [item.organization_id, notificationId, JSON.stringify({ notificationId })],
        );
      await client.query('COMMIT');
      return recipientCount;
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  private audienceSql() {
    return `SELECT DISTINCT ON (ps.id)
        ps.id,ps.platform,ps.provider_config_id,d.environment,
        (mrc.id IS NOT NULL) migration_enabled,
        route.identity_fingerprint,
        route.cohort_bucket,
        CASE
          WHEN COALESCE(mrc.mode,'new_platform_only'::migration_routing_mode)='new_platform_only'
            THEN 100
          WHEN COALESCE(mrc.mode,'new_platform_only'::migration_routing_mode)='canary'
            THEN mrc.canary_percentage
          ELSE 0
        END cohort_percentage,
        CASE
          WHEN COALESCE(mrc.emergency_paused,false)
            OR COALESCE(mrc.mode,'new_platform_only'::migration_routing_mode)
              IN ('legacy_only','emergency_rollback')
            THEN 'legacy_onesignal'
          WHEN mrc.mode='shadow' THEN 'shadow_only'
          WHEN COALESCE(mrc.mode,'new_platform_only'::migration_routing_mode)='new_platform_only'
            THEN 'new_platform'
          WHEN mrc.mode='canary' AND (
            route.cohort_bucket < mrc.canary_percentage
            OR EXISTS(
              SELECT 1 FROM notification_test_recipients mtr
               WHERE mtr.organization_id=$1 AND mtr.device_id=d.id
            )
          ) THEN 'new_platform'
          ELSE 'legacy_onesignal'
        END::migration_delivery_provider migration_provider
      FROM push_subscriptions ps
      JOIN devices d ON d.id=ps.device_id
      JOIN provider_configs pc ON pc.id=ps.provider_config_id
      LEFT JOIN migration_routing_configs mrc
        ON mrc.organization_id=ps.organization_id AND mrc.environment=d.environment
      CROSS JOIN LATERAL (
        SELECT
          encode(digest(ps.organization_id::text || ':' || ps.id::text,'sha256'),'hex')
            identity_fingerprint,
          (
            (
              get_byte(digest(ps.organization_id::text || ':' || ps.id::text,'sha256'),0)::bigint * 16777216
              + get_byte(digest(ps.organization_id::text || ':' || ps.id::text,'sha256'),1)::bigint * 65536
              + get_byte(digest(ps.organization_id::text || ':' || ps.id::text,'sha256'),2)::bigint * 256
              + get_byte(digest(ps.organization_id::text || ':' || ps.id::text,'sha256'),3)::bigint
            ) % 100
          )::int cohort_bucket
      ) route
     WHERE ps.organization_id=$1 AND ps.id>$3::uuid AND ps.status='active'
       AND ps.deleted_at IS NULL AND (ps.expires_at IS NULL OR ps.expires_at>now())
       AND d.deleted_at IS NULL AND pc.enabled AND pc.deleted_at IS NULL
       AND pc.environment=d.environment
       AND EXISTS(
         SELECT 1 FROM notification_targets nt
          WHERE nt.notification_id=$2 AND nt.include AND (
            nt.target_type='all' OR nt.platform=ps.platform OR nt.device_id=d.id
            OR nt.external_user_id=d.external_user_id
            OR (nt.topic_id IS NOT NULL AND EXISTS(
              SELECT 1 FROM device_topics dt
               WHERE dt.device_id=d.id AND dt.topic_id=nt.topic_id AND dt.unsubscribed_at IS NULL))
            OR (nt.target_type='test_group' AND EXISTS(
              SELECT 1 FROM notification_test_recipients tr
               WHERE tr.organization_id=$1 AND tr.device_id=d.id AND tr.name=nt.value->>'name'))
            OR (nt.segment_id IS NOT NULL AND EXISTS(
              SELECT 1 FROM segments s
               WHERE s.id=nt.segment_id AND s.organization_id=$1 AND s.deleted_at IS NULL
                 AND s.rule_tree->>'version'='1' AND s.rule_tree->>'operator'='and'
                 AND NOT EXISTS(
                   SELECT 1 FROM jsonb_array_elements(s.rule_tree->'rules') rule
                    WHERE NOT CASE
                      WHEN rule->>'field'='platform' AND rule->>'operator'='in'
                        THEN (rule->'value') ? ps.platform::text
                      WHEN rule->>'field'='last_seen_at' AND rule->>'operator'='gte'
                        THEN d.last_seen_at >= now() - make_interval(days => substring(rule->>'value' from '^P([0-9]+)D$')::int)
                      WHEN rule->>'field'='topic' AND rule->>'operator'='contains'
                        THEN EXISTS(
                          SELECT 1 FROM device_topics dt JOIN topics t ON t.id=dt.topic_id
                           WHERE dt.device_id=d.id AND dt.unsubscribed_at IS NULL
                             AND t.organization_id=$1 AND t.deleted_at IS NULL AND t.slug=rule->>'value')
                      ELSE false END)))
          ))
       AND NOT EXISTS(
         SELECT 1 FROM notification_targets nx
          WHERE nx.notification_id=$2 AND NOT nx.include AND (
            nx.platform=ps.platform OR nx.device_id=d.id OR nx.external_user_id=d.external_user_id
            OR (nx.topic_id IS NOT NULL AND EXISTS(
              SELECT 1 FROM device_topics dx
               WHERE dx.device_id=d.id AND dx.topic_id=nx.topic_id AND dx.unsubscribed_at IS NULL))
            OR (nx.target_type='test_group' AND EXISTS(
              SELECT 1 FROM notification_test_recipients tx
               WHERE tx.organization_id=$1 AND tx.device_id=d.id AND tx.name=nx.value->>'name'))
            OR (nx.segment_id IS NOT NULL AND EXISTS(
              SELECT 1 FROM segments sx
               WHERE sx.id=nx.segment_id AND sx.organization_id=$1 AND sx.deleted_at IS NULL
                 AND sx.rule_tree->>'version'='1' AND sx.rule_tree->>'operator'='and'
                 AND NOT EXISTS(
                   SELECT 1 FROM jsonb_array_elements(sx.rule_tree->'rules') rule
                    WHERE NOT CASE
                      WHEN rule->>'field'='platform' AND rule->>'operator'='in'
                        THEN (rule->'value') ? ps.platform::text
                      WHEN rule->>'field'='last_seen_at' AND rule->>'operator'='gte'
                        THEN d.last_seen_at >= now() - make_interval(days => substring(rule->>'value' from '^P([0-9]+)D$')::int)
                      WHEN rule->>'field'='topic' AND rule->>'operator'='contains'
                        THEN EXISTS(
                          SELECT 1 FROM device_topics ds JOIN topics ts ON ts.id=ds.topic_id
                           WHERE ds.device_id=d.id AND ds.unsubscribed_at IS NULL
                             AND ts.organization_id=$1 AND ts.deleted_at IS NULL AND ts.slug=rule->>'value')
                      ELSE false END)))
          ))
     ORDER BY ps.id LIMIT $4`;
  }
}

export class DeliveryProcessor {
  private readonly circuits: Readonly<Record<'fcm' | 'web_push', CircuitBreaker>>;
  public constructor(
    private readonly pool: Pool,
    private readonly providers: Readonly<Record<'fcm' | 'web_push', PushProvider>>,
    private readonly maxAttempts = 5,
    circuit = { failurePercent: 50, minSamples: 100, consecutiveFailures: 20 },
    private readonly retryBackoffMs: readonly number[] = [0, 5_000, 30_000, 120_000, 600_000],
    private readonly providerFactory?: ProviderAdapterFactory,
    private readonly subscriptionCipher?: SensitiveValueCipher,
    private readonly eventToken?: { readonly secret: string; readonly ttlSeconds: number },
  ) {
    const createCircuit = () =>
      new CircuitBreaker(
        circuit.consecutiveFailures,
        circuit.minSamples,
        circuit.failurePercent / 100,
      );
    this.circuits = { fcm: createCircuit(), web_push: createCircuit() };
  }
  public async deliver(batchId: string): Promise<void> {
    const batchResult = await this.pool.query<{
      notification_id: string;
      provider_config_id: string;
      platform: 'web' | 'android' | 'ios';
      status: string;
      batch_number: number;
      checksum: string;
    }>(
      `SELECT notification_id,provider_config_id,platform,status,batch_number,checksum FROM delivery_batches WHERE id=$1`,
      [batchId],
    );
    const batch = batchResult.rows[0];
    if (!batch || ['completed', 'cancelled'].includes(batch.status)) return;
    const notification = await this.pool.query<{
      organization_id: string;
      title: string;
      body: string;
      ttl_seconds: number;
      priority: 'low' | 'normal' | 'high' | 'breaking';
      image_url: string | null;
      click_url: string | null;
      icon_url: string | null;
      badge_url: string | null;
      collapse_key: string | null;
      custom_data: Record<string, unknown>;
      mutable_content: boolean;
      content_available: boolean;
      require_interaction: boolean;
      status: string;
      queued_at: Date | null;
    }>(
      `SELECT organization_id,title,body,ttl_seconds,priority,image_url,click_url,icon_url,
              badge_url,collapse_key,custom_data,mutable_content,content_available,
              require_interaction,status,queued_at
         FROM notifications WHERE id=$1`,
      [batch.notification_id],
    );
    const note = notification.rows[0];
    if (!note || note.status === 'cancelled') {
      await this.pool.query(
        `UPDATE delivery_batches SET status='cancelled',completed_at=now(),updated_at=now() WHERE id=$1`,
        [batchId],
      );
      return;
    }
    const providerKind = batch.platform === 'web' ? 'web_push' : 'fcm';
    if (this.circuits[providerKind].isOpen()) throw new Error(`Circuit open for ${providerKind}`);
    const recipients = await this.loadBatchRecipients(
      note.organization_id,
      batch.notification_id,
      batch.provider_config_id,
      batch.platform,
      batch.checksum,
    );
    if (isNotificationExpired(note.queued_at, note.ttl_seconds)) {
      for (const recipient of recipients) {
        const attempts = await this.pool.query<{ next: string }>(
          `SELECT (COALESCE(max(attempt_number),0)+1)::text AS next FROM delivery_attempts
            WHERE notification_id=$1 AND push_subscription_id=$2`,
          [batch.notification_id, recipient.id],
        );
        await this.pool.query(
          `INSERT INTO delivery_attempts
            (organization_id,notification_id,delivery_batch_id,push_subscription_id,
             attempt_number,provider,status,provider_error_code,attempted_at)
           VALUES($1,$2,$3,$4,$5,$6,'expired','TTL_EXPIRED',now())`,
          [
            note.organization_id,
            batch.notification_id,
            batchId,
            recipient.id,
            Number(attempts.rows[0]?.next ?? 1),
            providerKind,
          ],
        );
      }
      await this.pool.query(
        `UPDATE delivery_batches SET status='completed',completed_at=now(),updated_at=now() WHERE id=$1`,
        [batchId],
      );
      await this.pool.query(
        `INSERT INTO outbox_events(organization_id,aggregate_type,aggregate_id,event_type,payload)
         VALUES($1,'notification',$2,'notification.finalize_requested',$3::jsonb)`,
        [
          note.organization_id,
          batch.notification_id,
          JSON.stringify({ notificationId: batch.notification_id }),
        ],
      );
      return;
    }
    await this.pool.query(
      `UPDATE delivery_batches SET status='processing',attempts=attempts+1,started_at=COALESCE(started_at,now()),updated_at=now() WHERE id=$1`,
      [batchId],
    );
    const providerConfig = await this.loadProviderConfig(
      note.organization_id,
      batch.provider_config_id,
      providerKind,
    );
    const provider = this.providerFactory
      ? await this.providerFactory.get(providerConfig, batch.platform)
      : this.providers[providerKind];
    const providerRecipients = await Promise.all(
      recipients.map(async (row) => {
        const scenario = this.scenario(row.token_fingerprint ?? row.endpoint_fingerprint);
        if (!this.subscriptionCipher) {
          return scenario ? { subscriptionId: row.id, scenario } : { subscriptionId: row.id };
        }
        const eventToken = this.eventToken
          ? signNotificationEventToken(
              {
                organizationId: note.organization_id,
                notificationId: batch.notification_id,
                subscriptionId: row.id,
                deviceId: row.device_id,
                expiresAt: Math.floor(Date.now() / 1000) + this.eventToken.ttlSeconds,
              },
              this.eventToken.secret,
            )
          : undefined;
        if (batch.platform === 'web') {
          if (!row.endpoint || !row.p256dh_key || !row.auth_key) {
            throw new Error('Encrypted Web Push subscription is incomplete.');
          }
          return {
            subscriptionId: row.id,
            deviceId: row.device_id,
            webPush: {
              endpoint: await this.subscriptionCipher.decrypt(row.endpoint),
              p256dh: await this.subscriptionCipher.decrypt(row.p256dh_key),
              auth: await this.subscriptionCipher.decrypt(row.auth_key),
            },
            ...(eventToken ? { eventToken } : {}),
          };
        }
        if (!row.token_ciphertext) throw new Error('Encrypted FCM token is missing.');
        return {
          subscriptionId: row.id,
          deviceId: row.device_id,
          token: await this.subscriptionCipher.decrypt(row.token_ciphertext),
          ...(eventToken ? { eventToken } : {}),
        };
      }),
    );
    const providerStartedAt = Date.now();
    const result = await provider.sendBatch({
      notificationId: batch.notification_id,
      message: {
        title: note.title,
        body: note.body,
        ttlSeconds: note.ttl_seconds,
        priority: note.priority,
        ...(note.image_url ? { imageUrl: note.image_url } : {}),
        ...(note.click_url ? { clickUrl: note.click_url } : {}),
        ...(note.icon_url ? { iconUrl: note.icon_url } : {}),
        ...(note.badge_url ? { badgeUrl: note.badge_url } : {}),
        ...(note.collapse_key ? { collapseKey: note.collapse_key } : {}),
        customData: Object.fromEntries(
          Object.entries(note.custom_data).map(([key, value]) => [
            key,
            typeof value === 'string' ? value : JSON.stringify(value),
          ]),
        ),
        mutableContent: note.mutable_content,
        contentAvailable: note.content_available,
        requireInteraction: note.require_interaction,
      },
      recipients: providerRecipients,
    });
    const providerLatencyMs = Math.max(0, Date.now() - providerStartedAt);
    let retry = false;
    let retryAfterMs: number | undefined;
    for (const delivery of result.results) {
      const attempts = await this.pool.query<{ next: string }>(
        `SELECT (COALESCE(max(attempt_number),0)+1)::text AS next FROM delivery_attempts WHERE notification_id=$1 AND push_subscription_id=$2`,
        [batch.notification_id, delivery.subscriptionId],
      );
      const number = Number(attempts.rows[0]?.next ?? 1);
      await this.pool.query(
        `INSERT INTO delivery_attempts
          (organization_id,notification_id,delivery_batch_id,push_subscription_id,
           attempt_number,provider,status,provider_message_id,provider_error_code,
           latency_ms,attempted_at,accepted_at,delivered_at)
         VALUES($1,$2,$3,$4,$5,$6,$7::delivery_status,$8,$9,$10,now(),
           CASE WHEN $7::delivery_status IN ('accepted','delivered') THEN now() END,
           CASE WHEN $7::delivery_status='delivered' THEN now() END)`,
        [
          note.organization_id,
          batch.notification_id,
          batchId,
          delivery.subscriptionId,
          number,
          providerKind,
          delivery.status,
          delivery.providerMessageId ?? null,
          delivery.code,
          providerLatencyMs,
        ],
      );
      if (delivery.status === 'invalid_token')
        await this.pool.query(
          `UPDATE push_subscriptions SET status='invalid',invalid_reason=$2,last_failure_at=now(),failure_count=failure_count+1,updated_at=now() WHERE id=$1`,
          [delivery.subscriptionId, delivery.code],
        );
      else if (delivery.status === 'accepted' || delivery.status === 'delivered')
        await this.pool.query(
          `UPDATE push_subscriptions SET last_success_at=now(),failure_count=0,updated_at=now() WHERE id=$1`,
          [delivery.subscriptionId],
        );
      else
        await this.pool.query(
          `UPDATE push_subscriptions SET last_failure_at=now(),failure_count=failure_count+1,updated_at=now() WHERE id=$1`,
          [delivery.subscriptionId],
        );
      if (delivery.configurationFailure) this.circuits[providerKind].open();
      else
        this.circuits[providerKind].record(
          ['accepted', 'delivered', 'invalid_token'].includes(delivery.status),
        );
      retry ||= delivery.retryable && number < this.maxAttempts;
      if (delivery.retryable && number >= this.maxAttempts) {
        const jobKey = `delivery:${batch.notification_id}:${delivery.subscriptionId}`;
        await this.pool.query(
          `INSERT INTO dead_letter_items
            (organization_id,source_queue,job_name,job_key,payload,error_code,error_message,
             attempts,failed_at)
           SELECT $1,$2,'delivery.retry_exhausted',$3::varchar,$4::jsonb,$5,
                  'Provider delivery exhausted configured retry attempts',$6,now()
            WHERE NOT EXISTS(
              SELECT 1 FROM dead_letter_items
               WHERE organization_id=$1 AND job_key=$3::varchar AND resolved_at IS NULL)`,
          [
            note.organization_id,
            providerKind === 'web_push'
              ? 'notification.deliver.webpush'
              : 'notification.deliver.fcm',
            jobKey,
            JSON.stringify({
              notificationId: batch.notification_id,
              batchId,
              subscriptionId: delivery.subscriptionId,
            }),
            delivery.code,
            number,
          ],
        );
      }
      if (delivery.retryAfterMs !== undefined)
        retryAfterMs = Math.max(retryAfterMs ?? 0, delivery.retryAfterMs);
    }
    if (retry) {
      await this.pool.query(
        `UPDATE delivery_batches SET status='queued',updated_at=now() WHERE id=$1`,
        [batchId],
      );
      const attempt =
        (
          await this.pool.query<{ attempts: number }>(
            'SELECT attempts FROM delivery_batches WHERE id=$1',
            [batchId],
          )
        ).rows[0]?.attempts ?? 1;
      await this.pool.query(
        `INSERT INTO outbox_events(organization_id,aggregate_type,aggregate_id,event_type,payload)
         VALUES($1,'delivery_batch',$2,'delivery.batch.retry',$3::jsonb)`,
        [
          note.organization_id,
          batchId,
          JSON.stringify({
            batchId,
            notificationId: batch.notification_id,
            platform: batch.platform,
            delayMs: retryDelayMs(attempt, retryAfterMs, this.retryBackoffMs),
          }),
        ],
      );
    } else {
      await this.pool.query(
        `UPDATE delivery_batches SET status='completed',completed_at=now(),updated_at=now() WHERE id=$1`,
        [batchId],
      );
      await this.pool.query(
        `INSERT INTO outbox_events(organization_id,aggregate_type,aggregate_id,event_type,payload)
         VALUES($1,'notification',$2,'notification.finalize_requested',$3::jsonb)`,
        [
          note.organization_id,
          batch.notification_id,
          JSON.stringify({ notificationId: batch.notification_id }),
        ],
      );
    }
  }
  private scenario(fingerprint: string | null): MockScenario | undefined {
    if (!fingerprint) return undefined;
    for (const scenario of [
      'delivered',
      'invalid_token',
      'throttled',
      'timeout',
      'unavailable',
      'permanent_payload_error',
    ] as const) {
      if (
        fingerprint.startsWith(
          createHash('sha256').update(`mock:${scenario}`).digest('hex').slice(0, 8),
        )
      )
        return scenario;
    }
    return undefined;
  }

  private async loadBatchRecipients(
    organizationId: string,
    notificationId: string,
    providerConfigId: string,
    platform: 'web' | 'android' | 'ios',
    checksum: string,
  ) {
    const members = await this.pool.query<{
      id: string;
      device_id: string;
      token_fingerprint: string | null;
      token_ciphertext: Buffer | null;
      endpoint: string | null;
      endpoint_fingerprint: string | null;
      p256dh_key: string | null;
      auth_key: string | null;
      subscription_status: string;
      subscription_deleted_at: Date | null;
      latest_status: string | null;
      latest_code: string | null;
    }>(
      `SELECT ps.id,ps.device_id,ps.token_fingerprint,ps.token_ciphertext,ps.endpoint,
              ps.endpoint_fingerprint,ps.p256dh_key,ps.auth_key,
              ps.status::text AS subscription_status,ps.deleted_at AS subscription_deleted_at,
              latest.status::text AS latest_status,latest.provider_error_code AS latest_code
         FROM delivery_batch_recipients dbr
         JOIN push_subscriptions ps ON ps.id=dbr.push_subscription_id
         LEFT JOIN LATERAL (
           SELECT status,provider_error_code FROM delivery_attempts
            WHERE delivery_batch_id=dbr.delivery_batch_id
              AND push_subscription_id=dbr.push_subscription_id
            ORDER BY attempt_number DESC LIMIT 1
         ) latest ON true
        WHERE dbr.delivery_batch_id=(
          SELECT id FROM delivery_batches
           WHERE notification_id=$1 AND provider_config_id=$2 AND platform=$3 AND checksum=$4)
          AND dbr.organization_id=$5
        ORDER BY ps.id`,
      [notificationId, providerConfigId, platform, checksum, organizationId],
    );
    const candidate = notificationBatchChecksum(
      notificationId,
      members.rows.map((row) => row.id),
    );
    if (candidate !== checksum) throw new Error('Delivery batch recipient checksum mismatch.');
    return members.rows.filter(
      (row) =>
        row.subscription_status === 'active' &&
        row.subscription_deleted_at === null &&
        (row.latest_status === null ||
          ['throttled', 'unknown'].includes(row.latest_status) ||
          (row.latest_status === 'failed' && retryableProviderCode(row.latest_code))),
    );
  }

  private async loadProviderConfig(
    organizationId: string,
    providerConfigId: string,
    provider: 'fcm' | 'web_push',
  ): Promise<ProviderConfigRecord> {
    const result = await this.pool.query<{
      id: string;
      provider: 'fcm' | 'web_push';
      environment: 'development' | 'staging' | 'production';
      enabled: boolean;
      project_identifier: string | null;
      public_key: string | null;
      secret_reference: string | null;
      config: Record<string, unknown>;
      version: number;
    }>(
      `SELECT id,provider,environment,enabled,project_identifier,public_key,
              secret_reference,config,version
         FROM provider_configs
        WHERE id=$1 AND organization_id=$2 AND provider=$3
          AND enabled AND deleted_at IS NULL`,
      [providerConfigId, organizationId, provider],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Enabled provider configuration is unavailable.');
    return {
      id: row.id,
      provider: row.provider,
      environment: row.environment,
      enabled: row.enabled,
      projectIdentifier: row.project_identifier,
      publicKey: row.public_key,
      secretReference: row.secret_reference,
      config: row.config,
      version: row.version,
    };
  }
}

interface TestSendSubscriptionRow {
  readonly id: string;
  readonly device_id: string;
  readonly platform: 'web' | 'android' | 'ios';
  readonly provider_config_id: string;
  readonly provider: 'fcm' | 'web_push';
  readonly environment: 'development' | 'staging' | 'production';
  readonly enabled: boolean;
  readonly project_identifier: string | null;
  readonly public_key: string | null;
  readonly secret_reference: string | null;
  readonly config: Record<string, unknown>;
  readonly version: number;
  readonly token_ciphertext: Buffer | null;
  readonly endpoint: string | null;
  readonly p256dh_key: string | null;
  readonly auth_key: string | null;
}

export class TestSendProcessor {
  public constructor(
    private readonly pool: Pool,
    private readonly providers: Readonly<Record<'fcm' | 'web_push', PushProvider>>,
    private readonly providerFactory?: ProviderAdapterFactory,
    private readonly subscriptionCipher?: SensitiveValueCipher,
  ) {}

  public async send(outboxEventId: string): Promise<number> {
    const event = await this.pool.query<{
      organization_id: string;
      aggregate_id: string;
      payload: Record<string, unknown>;
    }>(
      `SELECT organization_id,aggregate_id,payload FROM outbox_events
        WHERE id=$1 AND event_type='notification.test_send_requested'`,
      [outboxEventId],
    );
    const item = event.rows[0];
    if (!item) return 0;
    const rawDeviceIds = item.payload.deviceIds;
    if (!Array.isArray(rawDeviceIds)) return 0;
    const deviceIds = rawDeviceIds.filter((value): value is string => typeof value === 'string');
    const notification = await this.pool.query<{
      title: string;
      body: string;
      ttl_seconds: number;
    }>('SELECT title,body,ttl_seconds FROM notifications WHERE id=$1', [item.aggregate_id]);
    const content = notification.rows[0];
    if (!content) return 0;
    const subscriptions = await this.pool.query<TestSendSubscriptionRow>(
      `SELECT ps.id,ps.device_id,ps.platform,ps.provider_config_id,ps.token_ciphertext,
              ps.endpoint,ps.p256dh_key,ps.auth_key,pc.provider,pc.environment,pc.enabled,
              pc.project_identifier,pc.public_key,pc.secret_reference,pc.config,pc.version
         FROM push_subscriptions ps
        JOIN devices d ON d.id=ps.device_id JOIN provider_configs pc ON pc.id=ps.provider_config_id
       WHERE ps.organization_id=$1 AND d.id=ANY($2::uuid[]) AND ps.status='active'
         AND ps.deleted_at IS NULL AND d.deleted_at IS NULL AND pc.enabled AND pc.deleted_at IS NULL`,
      [item.organization_id, deviceIds],
    );
    const groups = new Map<string, TestSendSubscriptionRow[]>();
    for (const row of subscriptions.rows) {
      const key = `${row.provider_config_id}:${row.platform}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    let allMock = true;
    for (const rows of groups.values()) {
      const first = rows[0];
      if (!first) continue;
      const config: ProviderConfigRecord = {
        id: first.provider_config_id,
        provider: first.provider,
        environment: first.environment,
        enabled: first.enabled,
        projectIdentifier: first.project_identifier,
        publicKey: first.public_key,
        secretReference: first.secret_reference,
        config: first.config,
        version: first.version,
      };
      const provider = this.providerFactory
        ? await this.providerFactory.get(config, first.platform)
        : this.providers[first.provider];
      const recipients = await Promise.all(
        rows.map(async (row) => {
          if (!this.subscriptionCipher) return { subscriptionId: row.id };
          if (row.platform === 'web') {
            if (!row.endpoint || !row.p256dh_key || !row.auth_key) {
              throw new Error('Encrypted Web Push test subscription is incomplete.');
            }
            return {
              subscriptionId: row.id,
              deviceId: row.device_id,
              webPush: {
                endpoint: await this.subscriptionCipher.decrypt(row.endpoint),
                p256dh: await this.subscriptionCipher.decrypt(row.p256dh_key),
                auth: await this.subscriptionCipher.decrypt(row.auth_key),
              },
            };
          }
          if (!row.token_ciphertext) throw new Error('Encrypted FCM test token is missing.');
          return {
            subscriptionId: row.id,
            deviceId: row.device_id,
            token: await this.subscriptionCipher.decrypt(row.token_ciphertext),
          };
        }),
      );
      const sent = await provider.sendBatch({
        notificationId: item.aggregate_id,
        message: { title: content.title, body: content.body, ttlSeconds: content.ttl_seconds },
        recipients,
      });
      allMock &&= sent.mock;
    }
    await this.pool.query(
      `INSERT INTO audit_logs(organization_id,actor_type,action,resource_type,resource_id,metadata)
       VALUES($1,'system','notification.test_send_completed','notification',$2,$3::jsonb)`,
      [
        item.organization_id,
        item.aggregate_id,
        JSON.stringify({
          recipientCount: subscriptions.rows.length,
          mock: allMock,
          excludedFromMetrics: true,
        }),
      ],
    );
    return subscriptions.rows.length;
  }
}

export class ProviderTestProcessor {
  public constructor(
    private readonly pool: Pool,
    private readonly providers: Readonly<Record<'fcm' | 'web_push', PushProvider>>,
    private readonly providerFactory?: ProviderAdapterFactory,
    private readonly subscriptionCipher?: SensitiveValueCipher,
  ) {}

  public async send(outboxEventId: string): Promise<number> {
    const result = await this.pool.query<{
      organization_id: string;
      aggregate_id: string;
      provider: 'fcm' | 'web_push';
      environment: 'development' | 'staging' | 'production';
      enabled: boolean;
      project_identifier: string | null;
      public_key: string | null;
      secret_reference: string | null;
      config: Record<string, unknown>;
      version: number;
      subscription_id: string;
      device_id: string;
      platform: 'web' | 'android' | 'ios';
      token_ciphertext: Buffer | null;
      endpoint: string | null;
      p256dh_key: string | null;
      auth_key: string | null;
    }>(
      `SELECT oe.organization_id,oe.aggregate_id,pc.provider,pc.environment,pc.enabled,
              pc.project_identifier,pc.public_key,pc.secret_reference,pc.config,pc.version,
              ps.id AS subscription_id,ps.device_id,ps.platform,ps.token_ciphertext,
              ps.endpoint,ps.p256dh_key,ps.auth_key
         FROM outbox_events oe
         JOIN provider_configs pc ON pc.id=oe.aggregate_id AND pc.organization_id=oe.organization_id
         JOIN push_subscriptions ps ON ps.id=(oe.payload->>'subscriptionId')::uuid
           AND ps.provider_config_id=pc.id AND ps.organization_id=oe.organization_id
        WHERE oe.id=$1 AND oe.event_type='provider.test_requested' AND pc.enabled
          AND pc.deleted_at IS NULL AND ps.status='active' AND ps.deleted_at IS NULL
          AND EXISTS(
            SELECT 1 FROM notification_test_recipients tr
             WHERE tr.organization_id=oe.organization_id AND tr.device_id=ps.device_id)`,
      [outboxEventId],
    );
    const row = result.rows[0];
    if (!row) return 0;
    const config: ProviderConfigRecord = {
      id: row.aggregate_id,
      provider: row.provider,
      environment: row.environment,
      enabled: row.enabled,
      projectIdentifier: row.project_identifier,
      publicKey: row.public_key,
      secretReference: row.secret_reference,
      config: row.config,
      version: row.version,
    };
    const provider = this.providerFactory
      ? await this.providerFactory.get(config, row.platform)
      : this.providers[row.provider];
    const recipient = this.subscriptionCipher
      ? row.platform === 'web'
        ? {
            subscriptionId: row.subscription_id,
            deviceId: row.device_id,
            webPush: {
              endpoint: await this.subscriptionCipher.decrypt(row.endpoint ?? ''),
              p256dh: await this.subscriptionCipher.decrypt(row.p256dh_key ?? ''),
              auth: await this.subscriptionCipher.decrypt(row.auth_key ?? ''),
            },
          }
        : {
            subscriptionId: row.subscription_id,
            deviceId: row.device_id,
            token: await this.subscriptionCipher.decrypt(row.token_ciphertext ?? Buffer.alloc(0)),
          }
      : { subscriptionId: row.subscription_id };
    const sent = await provider.sendBatch({
      notificationId: row.aggregate_id,
      recipients: [recipient],
      message: {
        title: 'Provider test',
        body: 'Single confirmed test recipient',
        ttlSeconds: 60,
        priority: 'normal',
      },
    });
    const delivery = sent.results[0];
    await this.pool.query(
      `INSERT INTO audit_logs
        (organization_id,actor_type,action,resource_type,resource_id,metadata)
       VALUES($1,'system','provider.test_completed','provider_config',$2,$3::jsonb)`,
      [
        row.organization_id,
        row.aggregate_id,
        JSON.stringify({
          subscriptionId: row.subscription_id,
          status: delivery?.status ?? 'unknown',
          code: delivery?.code ?? 'NO_RESULT',
          mock: sent.mock,
        }),
      ],
    );
    return 1;
  }
}

export class Finalizer {
  public constructor(private readonly pool: Pool) {}
  public async finalize(notificationId: string): Promise<string> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query<{ organization_id: string; status: string }>(
        'SELECT organization_id,status FROM notifications WHERE id=$1 FOR UPDATE',
        [notificationId],
      );
      const notification = locked.rows[0];
      if (notification?.status !== 'sending') {
        await client.query('ROLLBACK');
        return notification?.status ?? 'missing';
      }
      const pending = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM delivery_batches WHERE notification_id=$1 AND status IN ('pending','queued','processing')`,
        [notificationId],
      );
      if (Number(pending.rows[0]?.count ?? 0) > 0) {
        await client.query('ROLLBACK');
        return 'sending';
      }
      const counts = await client.query<{ total: string; success: string; failed: string }>(
        `SELECT count(*)::text total,count(*) FILTER(WHERE status IN ('accepted','delivered'))::text success,
              count(*) FILTER(WHERE status IN ('failed','invalid_token','throttled','unknown','expired'))::text failed
         FROM (SELECT DISTINCT ON (push_subscription_id) push_subscription_id,status
                 FROM delivery_attempts WHERE notification_id=$1
                ORDER BY push_subscription_id,attempt_number DESC) latest`,
        [notificationId],
      );
      const row = counts.rows[0] ?? { total: '0', success: '0', failed: '0' };
      const total = Number(row.total);
      const success = Number(row.success);
      const failed = Number(row.failed);
      const status = finalNotificationStatus(success, failed, total);
      await client.query(
        `UPDATE notifications SET status=$2,send_completed_at=now(),updated_at=now() WHERE id=$1 AND status='sending'`,
        [notificationId, status],
      );
      await client.query(
        `INSERT INTO audit_logs(organization_id,actor_type,action,resource_type,resource_id,metadata)
         VALUES($1,'system',$2,'notification',$3,$4::jsonb)`,
        [
          notification.organization_id,
          `notification.${status}`,
          notificationId,
          JSON.stringify({ total, accepted: success, failed }),
        ],
      );
      await client.query(
        `INSERT INTO outbox_events(organization_id,aggregate_type,aggregate_id,event_type,payload) SELECT organization_id,'notification',id,$2,$3::jsonb FROM notifications WHERE id=$1`,
        [
          notificationId,
          `notification.${status}`,
          JSON.stringify({ notificationId, total, accepted: success, failed }),
        ],
      );
      await client.query(
        `INSERT INTO outbox_events(organization_id,aggregate_type,aggregate_id,event_type,payload)
       SELECT organization_id,'notification',id,'notification.metrics_requested',$2::jsonb
         FROM notifications WHERE id=$1`,
        [notificationId, JSON.stringify({ notificationId })],
      );
      await client.query('COMMIT');
      return status;
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

export class MetricsAggregator {
  public constructor(private readonly pool: Pool) {}
  public async aggregate(notificationId: string) {
    await this.pool.query(
      `INSERT INTO notification_metrics_daily(organization_id,notification_id,metric_date,platform,targeted_count,attempted_count,accepted_count,delivered_count,failed_count,invalid_count,opened_count,clicked_count,unique_opened_count,unique_clicked_count) SELECT n.organization_id,n.id,CURRENT_DATE,ps.platform,count(DISTINCT da.push_subscription_id),count(*),count(*) FILTER(WHERE da.status IN ('accepted','delivered')),count(*) FILTER(WHERE da.status='delivered'),count(*) FILTER(WHERE da.status IN ('failed','throttled','unknown')),count(*) FILTER(WHERE da.status='invalid_token'),0,0,0,0 FROM notifications n JOIN delivery_attempts da ON da.notification_id=n.id JOIN push_subscriptions ps ON ps.id=da.push_subscription_id WHERE n.id=$1 GROUP BY n.organization_id,n.id,ps.platform ON CONFLICT(organization_id,notification_id,metric_date,platform) DO UPDATE SET targeted_count=EXCLUDED.targeted_count,attempted_count=EXCLUDED.attempted_count,accepted_count=EXCLUDED.accepted_count,delivered_count=EXCLUDED.delivered_count,failed_count=EXCLUDED.failed_count,invalid_count=EXCLUDED.invalid_count,updated_at=now()`,
      [notificationId],
    );
  }
}

export class EngineRuntime {
  public readonly pool: Pool;
  public readonly queues: QueueRegistry;
  private readonly workers: Worker<Record<string, unknown>>[] = [];
  private started = false;
  private processedJobs = 0;
  private failedJobs = 0;
  private totalProcessingMs = 0;
  public readonly outbox: OutboxPublisher;
  public readonly scheduler: Scheduler;
  public readonly resolver: AudienceResolver;
  public readonly delivery: DeliveryProcessor;
  public readonly testSend: TestSendProcessor;
  public readonly providerTest: ProviderTestProcessor;
  public readonly finalizer: Finalizer;
  public readonly metrics: MetricsAggregator;
  public constructor(private readonly config: EngineConfig) {
    this.pool = new Pool({ connectionString: config.databaseUrl });
    this.queues = new QueueRegistry(config.redisUrl);
    this.outbox = new OutboxPublisher(this.pool, this.queues);
    this.scheduler = new Scheduler(this.pool);
    this.resolver = new AudienceResolver(
      this.pool,
      config.batchSize,
      config.recipientVarianceAbsolute,
      config.recipientVariancePercent,
    );
    const realProviderFactory =
      config.providerMode === 'real'
        ? new ProviderAdapterFactory(
            'real',
            new MountedFileProviderSecretResolver(),
            config.providerMaximumConcurrency ?? config.deliveryConcurrency,
            config.mockScenarioDefault,
          )
        : undefined;
    const subscriptionCipher =
      config.providerMode === 'real' && config.subscriptionEncryptionKey
        ? new SensitiveValueCipher(config.subscriptionEncryptionKey)
        : undefined;
    this.delivery = new DeliveryProcessor(
      this.pool,
      {
        fcm: new MockPushProvider('fcm', config.mockScenarioDefault),
        web_push: new MockPushProvider('web_push', config.mockScenarioDefault),
      },
      config.maxAttempts,
      {
        failurePercent: config.circuitFailurePercent,
        minSamples: config.circuitMinSamples,
        consecutiveFailures: config.circuitConsecutiveFailures,
      },
      config.retryBackoffMs,
      realProviderFactory,
      subscriptionCipher,
      config.notificationEventHmacSecret
        ? {
            secret: config.notificationEventHmacSecret,
            ttlSeconds: config.notificationEventTokenTtlSeconds ?? 86_400,
          }
        : undefined,
    );
    this.testSend = new TestSendProcessor(
      this.pool,
      {
        fcm: new MockPushProvider('fcm', config.mockScenarioDefault),
        web_push: new MockPushProvider('web_push', config.mockScenarioDefault),
      },
      realProviderFactory,
      subscriptionCipher,
    );
    this.providerTest = new ProviderTestProcessor(
      this.pool,
      {
        fcm: new MockPushProvider('fcm', config.mockScenarioDefault),
        web_push: new MockPushProvider('web_push', config.mockScenarioDefault),
      },
      realProviderFactory,
      subscriptionCipher,
    );
    this.finalizer = new Finalizer(this.pool);
    this.metrics = new MetricsAggregator(this.pool);
  }
  public async validateProviderConfiguration(): Promise<void> {
    if (this.config.providerMode !== 'real') return;
    const result = await this.pool.query<{
      provider: 'fcm' | 'web_push';
      project_identifier: string | null;
      public_key: string | null;
      secret_reference: string | null;
      config: Record<string, unknown>;
    }>(
      `SELECT provider,project_identifier,public_key,secret_reference,config
         FROM provider_configs WHERE enabled AND deleted_at IS NULL`,
    );
    for (const row of result.rows) {
      if (row.provider === 'fcm' && (!row.project_identifier || !row.secret_reference)) {
        throw new Error('Enabled FCM provider configuration is incomplete.');
      }
      if (
        row.provider === 'web_push' &&
        (!row.public_key ||
          !row.secret_reference ||
          typeof row.config.subject !== 'string' ||
          row.config.subject.length === 0)
      ) {
        throw new Error('Enabled Web Push provider configuration is incomplete.');
      }
    }
  }
  public async readiness() {
    const checks = {
      database: false,
      migrations: false,
      redis: false,
      queues: false,
      providerConfiguration: false,
    };
    try {
      await this.pool.query('SELECT 1');
      checks.database = true;
      const migration = await this.pool.query<{ pending: number; applied: number }>(
        `SELECT
           count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS pending,
           count(*) FILTER (WHERE finished_at IS NOT NULL)::int AS applied
         FROM _prisma_migrations`,
      );
      const migrationStatus = migration.rows[0] ?? { pending: 1, applied: 0 };
      checks.migrations = migrationStatus.pending === 0 && migrationStatus.applied > 0;
      await this.validateProviderConfiguration();
      checks.providerConfiguration = true;
    } catch {
      // Readiness remains false and no secret-bearing error is returned.
    }
    checks.redis = await this.queues.ready();
    checks.queues = checks.redis && this.started && this.workers.length === 8;
    return {
      status: Object.values(checks).every(Boolean) ? ('ready' as const) : ('not_ready' as const),
      service: 'worker' as const,
      checks,
    };
  }
  public async operationalMetrics() {
    const [queues, operational] = await Promise.all([
      this.queues.counts().catch(() => []),
      this.pool
        .query<{
          outbox_backlog: number;
          unresolved_dead_letters: number;
          scheduled_lag_seconds: number;
          provider_average_latency_ms: number;
          provider_normalized_failures: number;
        }>(
          `SELECT
             (SELECT count(*)::int FROM outbox_events WHERE published_at IS NULL) AS outbox_backlog,
             (SELECT count(*)::int FROM dead_letter_items WHERE resolved_at IS NULL) AS unresolved_dead_letters,
             (SELECT COALESCE(EXTRACT(EPOCH FROM now()-min(scheduled_at)),0)::int
                FROM notifications WHERE status='scheduled' AND scheduled_at<=now()) AS scheduled_lag_seconds,
             (SELECT COALESCE(avg(latency_ms),0)::int FROM delivery_attempts
               WHERE attempted_at >= now()-interval '5 minutes') AS provider_average_latency_ms,
             (SELECT count(*)::int FROM delivery_attempts
               WHERE attempted_at >= now()-interval '5 minutes'
                 AND status IN ('failed','invalid_token','throttled','unknown'))
               AS provider_normalized_failures`,
        )
        .catch(() => ({ rows: [] })),
    ]);
    return {
      service: 'worker',
      processing: {
        completed: this.processedJobs,
        failed: this.failedJobs,
        averageDurationMs:
          this.processedJobs === 0 ? 0 : Math.round(this.totalProcessingMs / this.processedJobs),
      },
      queues,
      operational: operational.rows[0] ?? {
        outbox_backlog: null,
        unresolved_dead_letters: null,
        scheduled_lag_seconds: null,
        provider_average_latency_ms: null,
        provider_normalized_failures: null,
      },
    };
  }
  public start(): void {
    const connection = redisConnection(this.config.redisUrl);
    this.workers.push(
      new Worker<Record<string, unknown>>(
        'notification.resolve',
        async (job) =>
          job.name === 'notification.test_send_requested'
            ? this.testSend.send(String(job.data.outboxEventId))
            : job.name === 'provider.test_requested'
              ? this.providerTest.send(String(job.data.outboxEventId))
              : this.resolver.resolve(String(job.data.notificationId)),
        { connection, concurrency: this.config.resolveConcurrency },
      ),
      new Worker<Record<string, unknown>>(
        'notification.deliver.fcm',
        async (job) => this.delivery.deliver(String(job.data.batchId)),
        { connection, concurrency: this.config.deliveryConcurrency },
      ),
      new Worker<Record<string, unknown>>(
        'notification.deliver.webpush',
        async (job) => this.delivery.deliver(String(job.data.batchId)),
        { connection, concurrency: this.config.deliveryConcurrency },
      ),
      new Worker<Record<string, unknown>>(
        'notification.finalize',
        async (job) => this.finalizer.finalize(String(job.data.notificationId)),
        { connection },
      ),
      new Worker<Record<string, unknown>>(
        'notification.schedule',
        async () => this.scheduler.enqueueDue(),
        { connection },
      ),
      new Worker<Record<string, unknown>>(
        'notification.metrics',
        async (job) => this.metrics.aggregate(String(job.data.notificationId)),
        { connection },
      ),
      new Worker<Record<string, unknown>>(
        'subscription.cleanup',
        async () =>
          this.pool.query(
            `UPDATE push_subscriptions SET status='expired',updated_at=now()
              WHERE status='active' AND expires_at IS NOT NULL AND expires_at<=now()`,
          ),
        { connection },
      ),
      new Worker<Record<string, unknown>>(
        'deadletter.recovery',
        async (job) => this.recoverDeadLetter(String(job.data.deadLetterId)),
        { connection },
      ),
    );
    for (const worker of this.workers) {
      worker.on('completed', (job) => {
        this.processedJobs += 1;
        if (job.processedOn && job.finishedOn) {
          this.totalProcessingMs += Math.max(0, job.finishedOn - job.processedOn);
        }
      });
      worker.on('failed', (job, error) => {
        this.failedJobs += 1;
        if (job) void this.deadLetter(worker.name, job, error);
      });
    }
    this.started = true;
  }

  private async deadLetter(
    sourceQueue: string,
    job: Job<Record<string, unknown>>,
    error: Error,
  ): Promise<void> {
    const notificationId =
      typeof job.data.notificationId === 'string' ? job.data.notificationId : null;
    if (!notificationId) return;
    const organization = await this.pool.query<{ organization_id: string }>(
      'SELECT organization_id FROM notifications WHERE id=$1',
      [notificationId],
    );
    if (!organization.rows[0]) return;
    const payload = Object.fromEntries(
      ['notificationId', 'batchId', 'deadLetterId']
        .filter((key) => typeof job.data[key] === 'string')
        .map((key) => [key, job.data[key]]),
    );
    await this.pool.query(
      `INSERT INTO dead_letter_items
        (organization_id,source_queue,job_name,job_key,payload,error_code,error_message,
         stack_trace,attempts,failed_at)
       VALUES($1,$2,$3,$4,$5::jsonb,'WORKER_FAILED',$6,$7,$8,now())`,
      [
        organization.rows[0].organization_id,
        sourceQueue,
        job.name,
        job.id ?? null,
        JSON.stringify(payload),
        error.message.slice(0, 4000),
        error.stack ?? null,
        Math.max(1, job.attemptsMade),
      ],
    );
  }

  private async recoverDeadLetter(id: string): Promise<void> {
    const result = await this.pool.query<{
      source_queue: string;
      job_name: string;
      payload: Record<string, unknown>;
    }>('SELECT source_queue,job_name,payload FROM dead_letter_items WHERE id=$1', [id]);
    const item = result.rows[0];
    if (!item || !NOTIFICATION_QUEUES.includes(item.source_queue as NotificationQueue)) return;
    const sourceQueue = item.source_queue as NotificationQueue;
    if (sourceQueue === 'deadletter.recovery') return;
    const payload = Object.fromEntries(
      ['notificationId', 'batchId']
        .filter((key) => typeof item.payload[key] === 'string')
        .map((key) => [key, item.payload[key]]),
    );
    await this.queues
      .get(sourceQueue)
      .add(item.job_name, payload, { jobId: `deadletter-recovery-${id}` });
  }
  public async close(): Promise<void> {
    this.started = false;
    await Promise.all(this.workers.map((worker) => worker.close()));
    await this.queues.close();
    await this.pool.end();
  }
}
