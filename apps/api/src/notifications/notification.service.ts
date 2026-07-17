import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { canTransition, NOTIFICATION_PRIORITY, type NotificationStatus } from '@pulse/shared';
import type { PoolClient, QueryResultRow } from 'pg';
import { z } from 'zod';
import {
  APP_CONFIG,
  type AuthConfig,
  type PermissionContext,
  type RequestMetadata,
} from '../auth/auth.types.js';
import { DatabaseService } from '../auth/database.service.js';
import {
  decodeCursor,
  encodeCursor,
  NotificationError,
  notificationInputSchema,
  parseOrThrow,
  patchNotificationSchema,
  requestHash,
  scheduleSchema,
  sendSchema,
  type NotificationTargetInput,
  validateSegmentRuleTree,
} from './notification.types.js';

interface NotificationRow extends QueryResultRow {
  readonly id: string;
  readonly organization_id: string;
  readonly status: NotificationStatus;
  readonly priority: 'low' | 'normal' | 'high' | 'breaking';
  readonly title: string;
  readonly body: string;
  readonly version: number;
  readonly created_by_user_id: string;
  readonly created_at: Date;
  readonly expected_recipient_count: string | null;
}

interface RequestContext {
  readonly actor: PermissionContext;
  readonly metadata: RequestMetadata;
}

const mutableColumns = new Map<string, string>([
  ['externalId', 'external_id'],
  ['title', 'title'],
  ['body', 'body'],
  ['imageUrl', 'image_url'],
  ['clickUrl', 'click_url'],
  ['iconUrl', 'icon_url'],
  ['badgeUrl', 'badge_url'],
  ['category', 'category'],
  ['priority', 'priority'],
  ['ttlSeconds', 'ttl_seconds'],
  ['locale', 'locale'],
  ['customData', 'custom_data'],
  ['collapseKey', 'collapse_key'],
  ['requireInteraction', 'require_interaction'],
  ['silent', 'silent'],
  ['mutableContent', 'mutable_content'],
  ['contentAvailable', 'content_available'],
]);

function requiredRow<Row>(row: Row | undefined, message = 'Database write returned no row.'): Row {
  if (!row) throw new NotificationError('INTERNAL_ERROR', 500, message);
  return row;
}

@Injectable()
export class NotificationService {
  public constructor(
    private readonly database: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
  ) {}

  public async create(
    body: unknown,
    idempotencyKey: string | undefined,
    context: RequestContext,
  ): Promise<Record<string, unknown>> {
    if (!idempotencyKey)
      throw new NotificationError('IDEMPOTENCY_KEY_REQUIRED', 400, 'Idempotency-Key is required.');
    const input = parseOrThrow(notificationInputSchema, body);
    const hash = requestHash(input);
    return this.database.transaction(async (client) => {
      const previous = await client.query<{ request_hash: string; response_body: unknown }>(
        `SELECT request_hash, response_body FROM idempotency_records
          WHERE organization_id=$1 AND idempotency_key=$2 AND request_method='POST'
            AND request_path='/notifications' FOR UPDATE`,
        [context.actor.organizationId, idempotencyKey],
      );
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash)
          throw new NotificationError(
            'IDEMPOTENCY_CONFLICT',
            409,
            'Idempotency key was used with a different request.',
          );
        const response = previous.rows[0].response_body;
        if (!response || typeof response !== 'object' || Array.isArray(response))
          throw new NotificationError(
            'INTERNAL_ERROR',
            500,
            'Stored idempotency response is invalid.',
          );
        return response as Record<string, unknown>;
      }
      const userId = await this.actorUserId(client, context.actor);
      const inserted = await client.query<NotificationRow>(
        `INSERT INTO notifications
          (organization_id, external_id, idempotency_key, priority, title, body, image_url,
           click_url, icon_url, badge_url, category, locale, custom_data, ttl_seconds,
           collapse_key, require_interaction, silent, mutable_content, content_available,
           created_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,$18,$19,$20)
         RETURNING *`,
        [
          context.actor.organizationId,
          input.externalId ?? null,
          idempotencyKey,
          input.priority,
          input.title,
          input.body,
          input.imageUrl ?? null,
          input.clickUrl ?? null,
          input.iconUrl ?? null,
          input.badgeUrl ?? null,
          input.category ?? null,
          input.locale,
          JSON.stringify(input.customData),
          input.ttlSeconds,
          input.collapseKey ?? null,
          input.requireInteraction,
          input.silent,
          input.mutableContent,
          input.contentAvailable,
          userId,
        ],
      );
      const row = requiredRow(inserted.rows[0]);
      await this.replaceTargets(client, row.id, context.actor.organizationId, input.targets);
      await this.record(client, context, row.id, 'notification.created', { version: row.version });
      const response = this.present(row);
      await client.query(
        `INSERT INTO idempotency_records
          (organization_id,idempotency_key,request_method,request_path,request_hash,response_status,
           response_body,resource_type,resource_id,expires_at)
         VALUES ($1,$2,'POST','/notifications',$3,201,$4::jsonb,'notification',$5,now()+interval '7 days')`,
        [context.actor.organizationId, idempotencyKey, hash, JSON.stringify(response), row.id],
      );
      return response;
    });
  }

  public async list(query: Readonly<Record<string, unknown>>, actor: PermissionContext) {
    const limit = Math.min(Math.max(Number(query.limit ?? 50), 1), 100);
    const cursor = decodeCursor(typeof query.after === 'string' ? query.after : undefined);
    const values: unknown[] = [actor.organizationId, limit + 1];
    const clauses = ['organization_id=$1'];
    for (const [key, column] of [
      ['status', 'status'],
      ['priority', 'priority'],
      ['externalId', 'external_id'],
      ['createdBy', 'created_by_user_id'],
    ] as const) {
      if (typeof query[key] === 'string') {
        values.push(query[key]);
        clauses.push(`${column}=$${String(values.length)}`);
      }
    }
    for (const [key, column, operator] of [
      ['createdFrom', 'created_at', '>='],
      ['createdTo', 'created_at', '<='],
      ['scheduledFrom', 'scheduled_at', '>='],
      ['scheduledTo', 'scheduled_at', '<='],
    ] as const) {
      if (typeof query[key] === 'string') {
        const date = new Date(query[key]);
        if (Number.isNaN(date.getTime()))
          throw new NotificationError('VALIDATION_ERROR', 400, `${key} must be a timestamp.`);
        values.push(date);
        clauses.push(`${column}${operator}$${String(values.length)}`);
      }
    }
    if (typeof query.search === 'string' && query.search.trim()) {
      values.push(`%${query.search.trim()}%`);
      clauses.push(
        `(title ILIKE $${String(values.length)} OR body ILIKE $${String(values.length)})`,
      );
    }
    if (cursor) {
      values.push(cursor.createdAt, cursor.id);
      clauses.push(`(created_at,id)<($${String(values.length - 1)},$${String(values.length)})`);
    }
    const result = await this.database.query<NotificationRow>(
      `SELECT * FROM notifications WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC,id DESC LIMIT $2`,
      values,
    );
    const hasMore = result.rows.length > limit;
    const rows = result.rows.slice(0, limit);
    const last = rows.at(-1);
    return {
      data: rows.map((row) => this.present(row)),
      page: {
        limit,
        nextCursor:
          hasMore && last ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null,
        hasMore,
      },
    };
  }

  public async get(id: string, actor: PermissionContext): Promise<Record<string, unknown>> {
    const result = await this.database.query<NotificationRow>(
      `SELECT n.*, COALESCE(jsonb_agg(to_jsonb(t)) FILTER (WHERE t.id IS NOT NULL),'[]') AS targets
         FROM notifications n LEFT JOIN notification_targets t ON t.notification_id=n.id
        WHERE n.id=$1 AND n.organization_id=$2 GROUP BY n.id`,
      [id, actor.organizationId],
    );
    if (!result.rows[0])
      throw new NotificationError('NOT_FOUND', 404, 'Notification was not found.');
    const metrics = await this.database.query(
      `SELECT metric_date,platform,targeted_count,attempted_count,accepted_count,
              delivered_count,failed_count,invalid_count,opened_count,clicked_count,
              unique_opened_count,unique_clicked_count
         FROM notification_metrics_daily
        WHERE notification_id=$1 AND organization_id=$2
        ORDER BY metric_date DESC,platform`,
      [id, actor.organizationId],
    );
    return {
      ...this.present(result.rows[0]),
      metrics: metrics.rows.map((row) => this.present(row)),
    };
  }

  public async update(
    id: string,
    body: unknown,
    ifMatch: string | undefined,
    context: RequestContext,
  ) {
    const input = parseOrThrow(patchNotificationSchema, body);
    const version = this.parseVersion(ifMatch);
    return this.database.transaction(async (client) => {
      const row = await this.lock(client, id, context.actor.organizationId);
      if (!['draft', 'approved'].includes(row.status))
        throw new NotificationError(
          'INVALID_STATE_TRANSITION',
          409,
          'Only draft or approved notifications can be edited.',
        );
      if (row.version !== version)
        throw new NotificationError(
          'VERSION_CONFLICT',
          409,
          'Notification version does not match.',
        );
      const entries = Object.entries(input).filter(([key]) => key !== 'targets');
      const values: unknown[] = [];
      const sets = entries.map(([key, value]) => {
        values.push(key === 'customData' ? JSON.stringify(value) : value);
        const column = mutableColumns.get(key);
        if (!column) throw new NotificationError('VALIDATION_ERROR', 400, 'Unknown field.');
        return `${column}=$${String(values.length)}${key === 'customData' ? '::jsonb' : ''}`;
      });
      values.push(id, context.actor.organizationId, version);
      const updated = await client.query<NotificationRow>(
        `UPDATE notifications SET ${sets.length ? `${sets.join(',')},` : ''} status='draft',approved_by_user_id=NULL,approved_at=NULL,version=version+1,updated_at=now()
          WHERE id=$${String(values.length - 2)} AND organization_id=$${String(values.length - 1)} AND version=$${String(values.length)} RETURNING *`,
        values,
      );
      if (input.targets)
        await this.replaceTargets(client, id, context.actor.organizationId, input.targets);
      await client.query(
        `UPDATE notification_approvals SET status='cancelled',decided_at=now() WHERE notification_id=$1 AND status='pending'`,
        [id],
      );
      await this.record(client, context, id, 'notification.updated', {
        previousVersion: version,
        version: version + 1,
      });
      return this.present(requiredRow(updated.rows[0]));
    });
  }

  public async preview(id: string, actor: PermissionContext) {
    const notification = await this.get(id, actor);
    return {
      notificationId: id,
      mock: true,
      payloads: {
        fcm: {
          notification: { title: notification.title, body: notification.body },
          data: notification.customData ?? {},
        },
        webPush: {
          title: notification.title,
          body: notification.body,
          data: { notificationId: id },
        },
      },
    };
  }

  public async testSend(id: string, body: unknown, context: RequestContext) {
    const input = parseOrThrow(
      z.object({
        deviceIds: z.array(z.uuid()).min(1).max(100),
        reason: z.string().min(1).max(500),
      }),
      body,
    );
    await this.get(id, context.actor);
    await this.database.transaction(async (client) =>
      this.record(client, context, id, 'notification.test_send_requested', {
        deviceIds: input.deviceIds,
        deviceCount: input.deviceIds.length,
        reason: input.reason,
        excludedFromMetrics: true,
      }),
    );
    return { notificationId: id, status: 'queued', mock: true, test: true };
  }

  public submitApproval(id: string, context: RequestContext) {
    return this.database.transaction(async (client) => {
      const row = await this.lock(client, id, context.actor.organizationId);
      this.assertTransition(row.status, 'pending_approval');
      const userId = await this.actorUserId(client, context.actor);
      await client.query(
        `INSERT INTO notification_approvals(notification_id,requested_by_user_id) VALUES($1,$2)`,
        [id, userId],
      );
      const updated = await client.query<NotificationRow>(
        `UPDATE notifications SET status='pending_approval',version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,
        [id],
      );
      await this.record(client, context, id, 'notification.approval_requested', {
        version: requiredRow(updated.rows[0]).version,
      });
      return this.present(requiredRow(updated.rows[0]));
    });
  }

  public decide(
    id: string,
    approve: boolean,
    comment: string | undefined,
    context: RequestContext,
  ) {
    return this.database.transaction(async (client) => {
      const row = await this.lock(client, id, context.actor.organizationId);
      if (row.status !== 'pending_approval')
        throw new NotificationError(
          'INVALID_STATE_TRANSITION',
          409,
          'Notification is not pending approval.',
        );
      const userId = await this.actorUserId(client, context.actor);
      if (approve && row.priority === 'breaking' && row.created_by_user_id === userId)
        throw new NotificationError(
          'DUAL_CONTROL_REQUIRED',
          409,
          'Creator cannot approve their own breaking notification.',
        );
      const target = approve ? 'approved' : 'draft';
      await client.query(
        `UPDATE notification_approvals SET status=$2,reviewer_user_id=$3,comment=$4,decided_at=now() WHERE notification_id=$1 AND status='pending'`,
        [id, approve ? 'approved' : 'rejected', userId, comment ?? null],
      );
      const updated = await client.query<NotificationRow>(
        `UPDATE notifications SET status=$2,approved_by_user_id=$3,approved_at=$4,version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,
        [id, target, approve ? userId : null, approve ? new Date() : null],
      );
      await this.record(
        client,
        context,
        id,
        approve ? 'notification.approved' : 'notification.rejected',
        { version: requiredRow(updated.rows[0]).version },
      );
      return this.present(requiredRow(updated.rows[0]));
    });
  }

  public async send(
    id: string,
    body: unknown,
    idempotencyKey: string | undefined,
    context: RequestContext,
  ) {
    return this.queue(id, body, idempotencyKey, context, false);
  }
  public async schedule(
    id: string,
    body: unknown,
    idempotencyKey: string | undefined,
    context: RequestContext,
  ) {
    return this.queue(id, body, idempotencyKey, context, true);
  }

  public async cancel(id: string, reason: string | undefined, context: RequestContext) {
    return this.database.transaction(async (client) => {
      const row = await this.lock(client, id, context.actor.organizationId);
      this.assertTransition(row.status, 'cancelled');
      const updated = await client.query<NotificationRow>(
        `UPDATE notifications SET status='cancelled',cancelled_at=now(),cancellation_reason=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,
        [id, reason ?? 'Cancelled by operator'],
      );
      await client.query(
        `UPDATE notification_jobs SET status='cancelled',completed_at=now(),updated_at=now() WHERE notification_id=$1 AND status IN ('pending','queued')`,
        [id],
      );
      await this.record(client, context, id, 'notification.cancelled', {
        previousStatus: row.status,
      });
      return this.present(requiredRow(updated.rows[0]));
    });
  }

  public async duplicate(id: string, context: RequestContext) {
    const original = await this.get(id, context.actor);
    const targets = Array.isArray(original.targets)
      ? original.targets.flatMap((value: unknown): NotificationTargetInput[] => {
          if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
          const target = value as Readonly<Record<string, unknown>>;
          const type = target.target_type;
          if (
            type !== 'all' &&
            type !== 'platform' &&
            type !== 'topic' &&
            type !== 'segment' &&
            type !== 'device' &&
            type !== 'external_user' &&
            type !== 'test_group'
          )
            return [];
          const storedValue = target.value;
          const testGroup =
            storedValue && typeof storedValue === 'object' && !Array.isArray(storedValue)
              ? (storedValue as Readonly<Record<string, unknown>>).name
              : undefined;
          return [
            {
              type,
              include: target.include !== false,
              ...(typeof target.platform === 'string'
                ? { platform: target.platform as 'web' | 'android' | 'ios' }
                : {}),
              ...(typeof target.topic_id === 'string' ? { topicId: target.topic_id } : {}),
              ...(typeof target.segment_id === 'string' ? { segmentId: target.segment_id } : {}),
              ...(typeof target.device_id === 'string' ? { deviceId: target.device_id } : {}),
              ...(typeof target.external_user_id === 'string'
                ? { externalUserId: target.external_user_id }
                : {}),
              ...(typeof testGroup === 'string' ? { testGroup } : {}),
            },
          ];
        })
      : [];
    return this.create(
      {
        title: original.title,
        body: original.body,
        priority: original.priority,
        ttlSeconds: original.ttlSeconds ?? 21600,
        locale: original.locale ?? 'tr-TR',
        customData: original.customData ?? {},
        ...(typeof original.imageUrl === 'string' ? { imageUrl: original.imageUrl } : {}),
        ...(typeof original.clickUrl === 'string' ? { clickUrl: original.clickUrl } : {}),
        targets: targets.length > 0 ? targets : [{ type: 'all' }],
      },
      `duplicate-${id}-${randomUUID()}`,
      context,
    );
  }

  public async related(
    id: string,
    table:
      | 'notification_jobs'
      | 'delivery_batches'
      | 'delivery_attempts'
      | 'notification_approvals'
      | 'audit_logs',
    actor: PermissionContext,
  ) {
    await this.get(id, actor);
    const result =
      table === 'audit_logs'
        ? await this.database.query(
            `SELECT id,actor_type,action,resource_type,resource_id,metadata,created_at
             FROM audit_logs
             WHERE organization_id=$1 AND resource_type='notification' AND resource_id=$2
             ORDER BY created_at DESC LIMIT 100`,
            [actor.organizationId, id],
          )
        : await this.database.query(
            `SELECT * FROM ${table} WHERE notification_id=$1 ORDER BY created_at DESC LIMIT 100`,
            [id],
          );
    return { data: result.rows };
  }

  private async queue(
    id: string,
    body: unknown,
    key: string | undefined,
    context: RequestContext,
    scheduled: boolean,
  ): Promise<Record<string, unknown>> {
    if (!key)
      throw new NotificationError('IDEMPOTENCY_KEY_REQUIRED', 400, 'Idempotency-Key is required.');
    const parsed = parseOrThrow(scheduled ? scheduleSchema : sendSchema, body);
    return this.database.transaction(async (client) => {
      const path = `/notifications/${id}/${scheduled ? 'schedule' : 'send'}`;
      const hash = requestHash(parsed);
      const prior = await client.query<{ request_hash: string; response_body: unknown }>(
        `SELECT request_hash,response_body FROM idempotency_records WHERE organization_id=$1 AND idempotency_key=$2 AND request_method='POST' AND request_path=$3 FOR UPDATE`,
        [context.actor.organizationId, key, path],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== hash)
          throw new NotificationError(
            'IDEMPOTENCY_CONFLICT',
            409,
            'Idempotency key was used with a different request.',
          );
        const response = prior.rows[0].response_body;
        if (!response || typeof response !== 'object' || Array.isArray(response))
          throw new NotificationError(
            'INTERNAL_ERROR',
            500,
            'Stored idempotency response is invalid.',
          );
        return response as Record<string, unknown>;
      }
      const row = await this.lock(client, id, context.actor.organizationId);
      if (row.version !== parsed.notificationVersion)
        throw new NotificationError(
          'VERSION_CONFLICT',
          409,
          'Notification version does not match.',
        );
      const actual = await this.countAudience(client, id, context.actor.organizationId);
      if (
        Math.abs(parsed.expectedRecipientCount - actual) >
        Math.max(
          this.config.NOTIFICATION_RECIPIENT_VARIANCE_ABSOLUTE,
          parsed.expectedRecipientCount *
            (this.config.NOTIFICATION_RECIPIENT_VARIANCE_PERCENT / 100),
        )
      )
        throw new NotificationError(
          'RECIPIENT_COUNT_CHANGED',
          409,
          'Recipient count changed beyond the confirmation threshold.',
        );
      const settings = await client.query<{
        require_approval_over_recipient_count: number;
        breaking_news_requires_approval: boolean;
      }>(
        `SELECT require_approval_over_recipient_count,breaking_news_requires_approval FROM organization_settings WHERE organization_id=$1`,
        [context.actor.organizationId],
      );
      const requiresApproval =
        (row.priority === 'breaking' &&
          (settings.rows[0]?.breaking_news_requires_approval ?? true)) ||
        actual >= (settings.rows[0]?.require_approval_over_recipient_count ?? 50000);
      if (requiresApproval && row.status !== 'approved')
        throw new NotificationError('APPROVAL_REQUIRED', 409, 'Notification requires approval.');
      const target: NotificationStatus = scheduled ? 'scheduled' : 'queued';
      this.assertTransition(row.status, target);
      const rawScheduledAt = (parsed as Readonly<Record<string, unknown>>).scheduledAt;
      const scheduledAt = scheduled
        ? new Date(typeof rawScheduledAt === 'string' ? rawScheduledAt : '')
        : new Date();
      if (scheduled && scheduledAt.getTime() <= Date.now())
        throw new NotificationError('VALIDATION_ERROR', 400, 'scheduledAt must be in the future.');
      await client.query<NotificationRow>(
        `UPDATE notifications SET status=$2,scheduled_at=$3,queued_at=$4,expected_recipient_count=$5,version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,
        [id, target, scheduled ? scheduledAt : null, scheduled ? null : new Date(), actual],
      );
      const job = await client.query<{ id: string }>(
        `INSERT INTO notification_jobs(notification_id,organization_id,job_type,status,priority,scheduled_for,max_attempts) VALUES($1,$2,$3,'pending',$4,$5,5) RETURNING id`,
        [
          id,
          context.actor.organizationId,
          scheduled ? 'schedule' : 'resolve',
          NOTIFICATION_PRIORITY[row.priority],
          scheduledAt,
        ],
      );
      const jobRow = requiredRow(job.rows[0]);
      await this.record(
        client,
        context,
        id,
        scheduled ? 'notification.scheduled' : 'notification.queued',
        { jobId: jobRow.id, expectedRecipientCount: actual },
      );
      const response = {
        notificationId: id,
        status: target,
        jobId: jobRow.id,
        estimatedRecipientCount: actual,
      };
      await client.query(
        `INSERT INTO idempotency_records(organization_id,idempotency_key,request_method,request_path,request_hash,response_status,response_body,resource_type,resource_id,expires_at) VALUES($1,$2,'POST',$3,$4,202,$5::jsonb,'notification',$6,now()+interval '24 hours')`,
        [context.actor.organizationId, key, path, hash, JSON.stringify(response), id],
      );
      return response;
    });
  }

  private async countAudience(
    client: PoolClient,
    id: string,
    organizationId: string,
  ): Promise<number> {
    const result = await client.query<{ count: string }>(
      `SELECT count(DISTINCT ps.id)::text AS count
         FROM push_subscriptions ps JOIN devices d ON d.id=ps.device_id
         JOIN provider_configs pc ON pc.id=ps.provider_config_id
        WHERE ps.organization_id=$1 AND ps.status='active' AND ps.deleted_at IS NULL
          AND (ps.expires_at IS NULL OR ps.expires_at>now()) AND d.deleted_at IS NULL
          AND pc.enabled AND pc.deleted_at IS NULL AND pc.environment=d.environment
          AND EXISTS(SELECT 1 FROM notification_targets nt
            WHERE nt.notification_id=$2 AND nt.include AND (
              nt.target_type='all' OR nt.platform=ps.platform OR nt.device_id=d.id
              OR nt.external_user_id=d.external_user_id
              OR (nt.topic_id IS NOT NULL AND EXISTS(SELECT 1 FROM device_topics dt
                WHERE dt.device_id=d.id AND dt.topic_id=nt.topic_id AND dt.unsubscribed_at IS NULL))
              OR (nt.target_type='test_group' AND EXISTS(SELECT 1 FROM notification_test_recipients tr
                WHERE tr.organization_id=$1 AND tr.device_id=d.id AND tr.name=nt.value->>'name'))
              OR (nt.segment_id IS NOT NULL AND EXISTS(SELECT 1 FROM segments s
                WHERE s.id=nt.segment_id AND s.organization_id=$1 AND s.deleted_at IS NULL
                  AND s.rule_tree->>'version'='1' AND s.rule_tree->>'operator'='and'
                  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s.rule_tree->'rules') rule
                    WHERE NOT CASE
                      WHEN rule->>'field'='platform' AND rule->>'operator'='in'
                        THEN (rule->'value') ? ps.platform::text
                      WHEN rule->>'field'='last_seen_at' AND rule->>'operator'='gte'
                        THEN d.last_seen_at>=now()-make_interval(days=>substring(rule->>'value' from '^P([0-9]+)D$')::int)
                      WHEN rule->>'field'='topic' AND rule->>'operator'='contains'
                        THEN EXISTS(SELECT 1 FROM device_topics ds JOIN topics ts ON ts.id=ds.topic_id
                          WHERE ds.device_id=d.id AND ds.unsubscribed_at IS NULL
                            AND ts.organization_id=$1 AND ts.deleted_at IS NULL AND ts.slug=rule->>'value')
                      ELSE false END)))))
          AND NOT EXISTS(SELECT 1 FROM notification_targets nx
            WHERE nx.notification_id=$2 AND NOT nx.include AND (
              nx.platform=ps.platform OR nx.device_id=d.id OR nx.external_user_id=d.external_user_id
              OR (nx.topic_id IS NOT NULL AND EXISTS(SELECT 1 FROM device_topics dx
                WHERE dx.device_id=d.id AND dx.topic_id=nx.topic_id AND dx.unsubscribed_at IS NULL))
              OR (nx.target_type='test_group' AND EXISTS(SELECT 1 FROM notification_test_recipients tx
                WHERE tx.organization_id=$1 AND tx.device_id=d.id AND tx.name=nx.value->>'name'))
              OR (nx.segment_id IS NOT NULL AND EXISTS(SELECT 1 FROM segments sx
                WHERE sx.id=nx.segment_id AND sx.organization_id=$1 AND sx.deleted_at IS NULL
                  AND sx.rule_tree->>'version'='1' AND sx.rule_tree->>'operator'='and'
                  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(sx.rule_tree->'rules') rule
                    WHERE NOT CASE
                      WHEN rule->>'field'='platform' AND rule->>'operator'='in'
                        THEN (rule->'value') ? ps.platform::text
                      WHEN rule->>'field'='last_seen_at' AND rule->>'operator'='gte'
                        THEN d.last_seen_at>=now()-make_interval(days=>substring(rule->>'value' from '^P([0-9]+)D$')::int)
                      WHEN rule->>'field'='topic' AND rule->>'operator'='contains'
                        THEN EXISTS(SELECT 1 FROM device_topics ds JOIN topics ts ON ts.id=ds.topic_id
                          WHERE ds.device_id=d.id AND ds.unsubscribed_at IS NULL
                            AND ts.organization_id=$1 AND ts.deleted_at IS NULL AND ts.slug=rule->>'value')
                      ELSE false END)))))`,
      [organizationId, id],
    );
    return Number(result.rows[0]?.count ?? 0);
  }
  private async replaceTargets(
    client: PoolClient,
    notificationId: string,
    organizationId: string,
    targets: readonly NotificationTargetInput[],
  ) {
    await client.query('DELETE FROM notification_targets WHERE notification_id=$1', [
      notificationId,
    ]);
    for (const target of targets) {
      let topicId = target.topicId ?? null;
      if (target.topicSlug) {
        const topic = await client.query<{ id: string }>(
          'SELECT id FROM topics WHERE organization_id=$1 AND slug=$2 AND deleted_at IS NULL',
          [organizationId, target.topicSlug],
        );
        if (!topic.rows[0])
          throw new NotificationError('INVALID_TARGET', 422, 'Topic target was not found.');
        topicId = topic.rows[0].id;
      }
      if (target.segmentId) {
        const segment = await client.query<{ rule_tree: unknown }>(
          `SELECT rule_tree FROM segments WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL`,
          [target.segmentId, organizationId],
        );
        if (!segment.rows[0])
          throw new NotificationError('INVALID_TARGET', 422, 'Segment target was not found.');
        validateSegmentRuleTree(segment.rows[0].rule_tree);
      }
      const value = target.type === 'test_group' ? { name: target.testGroup } : null;
      await client.query(
        `INSERT INTO notification_targets(notification_id,target_type,include,platform,topic_id,segment_id,device_id,external_user_id,value) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
        [
          notificationId,
          target.type,
          target.include,
          target.platform ?? null,
          topicId,
          target.segmentId ?? null,
          target.deviceId ?? null,
          target.externalUserId ?? null,
          value === null ? null : JSON.stringify(value),
        ],
      );
    }
  }
  private async lock(client: PoolClient, id: string, organizationId: string) {
    const result = await client.query<NotificationRow>(
      'SELECT * FROM notifications WHERE id=$1 AND organization_id=$2 FOR UPDATE',
      [id, organizationId],
    );
    if (!result.rows[0])
      throw new NotificationError('NOT_FOUND', 404, 'Notification was not found.');
    return result.rows[0];
  }
  private assertTransition(from: NotificationStatus, to: NotificationStatus) {
    if (!canTransition(from, to))
      throw new NotificationError(
        'INVALID_STATE_TRANSITION',
        409,
        `Cannot transition notification from ${from} to ${to}.`,
      );
  }
  private parseVersion(ifMatch: string | undefined) {
    const match = /^"version-(\d+)"$/u.exec(ifMatch ?? '');
    if (!match)
      throw new NotificationError(
        'IF_MATCH_REQUIRED',
        400,
        'If-Match must contain a notification version.',
      );
    return Number(match[1]);
  }
  private async actorUserId(client: PoolClient, actor: PermissionContext) {
    if (actor.actorType === 'user') return actor.userId;
    const result = await client.query<{ created_by_user_id: string }>(
      'SELECT created_by_user_id FROM api_keys WHERE id=$1 AND organization_id=$2',
      [actor.apiKeyId, actor.organizationId],
    );
    if (!result.rows[0])
      throw new NotificationError('AUTH_PERMISSION_DENIED', 403, 'API key owner is unavailable.');
    return result.rows[0].created_by_user_id;
  }
  private async record(
    client: PoolClient,
    context: RequestContext,
    id: string,
    eventType: string,
    metadata: Record<string, unknown>,
  ) {
    const actor =
      context.actor.actorType === 'user'
        ? { userId: context.actor.userId, apiKeyId: null, type: 'user' }
        : { userId: null, apiKeyId: context.actor.apiKeyId, type: 'api_key' };
    await client.query(
      `INSERT INTO audit_logs(organization_id,actor_user_id,actor_api_key_id,actor_type,action,resource_type,resource_id,request_id,ip_address,user_agent,metadata) VALUES($1,$2,$3,$4,$5,'notification',$6,$7,$8,$9,$10::jsonb)`,
      [
        context.actor.organizationId,
        actor.userId,
        actor.apiKeyId,
        actor.type,
        eventType,
        id,
        context.metadata.requestId,
        context.metadata.ipAddress,
        context.metadata.userAgent,
        JSON.stringify(metadata),
      ],
    );
    await client.query(
      `INSERT INTO outbox_events(organization_id,aggregate_type,aggregate_id,event_type,payload) VALUES($1,'notification',$2,$3,$4::jsonb)`,
      [
        context.actor.organizationId,
        id,
        eventType,
        JSON.stringify({ notificationId: id, ...metadata }),
      ],
    );
  }
  private present(row: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const output: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      output[key.replace(/_([a-z])/gu, (_match: string, letter: string) => letter.toUpperCase())] =
        typeof value === 'bigint' ? value.toString() : value;
    }
    return output;
  }
}
