import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../auth/database.service.js';
import type { PermissionContext, RequestMetadata } from '../auth/auth.types.js';
import { NotificationError } from '../notifications/notification.types.js';
import type { z } from 'zod';
import type { segmentInputSchema, topicInputSchema } from './admin.types.js';

type TopicInput = z.infer<typeof topicInputSchema>;
type SegmentInput = z.infer<typeof segmentInputSchema>;

function actorColumns(actor: PermissionContext): readonly [string | null, string | null, string] {
  return actor.actorType === 'user'
    ? [actor.userId, null, 'user']
    : [null, actor.apiKeyId, 'api_key'];
}

@Injectable()
export class AdminService {
  public constructor(private readonly database: DatabaseService) {}

  public async dashboard(actor: PermissionContext) {
    const result = await this.database.query<{
      active: string;
      web: string;
      android: string;
      ios: string;
      invalid: string;
      scheduled: string;
      pending: string;
      dead_letters: string;
      targeted: string;
      attempted: string;
      accepted: string;
      delivered: string;
      failed: string;
      opened: string;
      clicked: string;
    }>(
      `SELECT
        (SELECT count(*) FROM push_subscriptions ps WHERE ps.organization_id=$1 AND ps.status='active')::text active,
        (SELECT count(*) FROM push_subscriptions ps WHERE ps.organization_id=$1 AND ps.status='active' AND ps.platform='web')::text web,
        (SELECT count(*) FROM push_subscriptions ps WHERE ps.organization_id=$1 AND ps.status='active' AND ps.platform='android')::text android,
        (SELECT count(*) FROM push_subscriptions ps WHERE ps.organization_id=$1 AND ps.status='active' AND ps.platform='ios')::text ios,
        (SELECT count(*) FROM push_subscriptions ps WHERE ps.organization_id=$1 AND ps.status='invalid')::text invalid,
        (SELECT count(*) FROM notifications n WHERE n.organization_id=$1 AND n.status='scheduled')::text scheduled,
        (SELECT count(*) FROM notifications n WHERE n.organization_id=$1 AND n.status='pending_approval')::text pending,
        (SELECT count(*) FROM dead_letter_items d WHERE d.organization_id=$1 AND d.resolved_at IS NULL)::text dead_letters,
        COALESCE((SELECT sum(targeted_count) FROM notification_metrics_daily m WHERE m.organization_id=$1),0)::text targeted,
        COALESCE((SELECT sum(attempted_count) FROM notification_metrics_daily m WHERE m.organization_id=$1),0)::text attempted,
        COALESCE((SELECT sum(accepted_count) FROM notification_metrics_daily m WHERE m.organization_id=$1),0)::text accepted,
        COALESCE((SELECT sum(delivered_count) FROM notification_metrics_daily m WHERE m.organization_id=$1),0)::text delivered,
        COALESCE((SELECT sum(failed_count) FROM notification_metrics_daily m WHERE m.organization_id=$1),0)::text failed,
        COALESCE((SELECT sum(opened_count) FROM notification_metrics_daily m WHERE m.organization_id=$1),0)::text opened,
        COALESCE((SELECT sum(clicked_count) FROM notification_metrics_daily m WHERE m.organization_id=$1),0)::text clicked`,
      [actor.organizationId],
    );
    const recent = await this.database.query(
      `SELECT id,title,status,priority,version,created_by_user_id AS "createdByUserId",
              created_at AS "createdAt",scheduled_at AS "scheduledAt",
              expected_recipient_count AS "expectedRecipientCount",
              final_recipient_count AS "finalRecipientCount"
       FROM notifications WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 8`,
      [actor.organizationId],
    );
    const row = result.rows[0];
    if (!row) throw new NotificationError('INTERNAL_ERROR', 500, 'Dashboard query failed.');
    const number = (value: string) => Number(value);
    return {
      audience: {
        active: number(row.active),
        web: number(row.web),
        android: number(row.android),
        ios: number(row.ios),
        invalid: number(row.invalid),
      },
      delivery: {
        targeted: number(row.targeted),
        attempted: number(row.attempted),
        accepted: number(row.accepted),
        delivered: number(row.delivered),
        failed: number(row.failed),
        opened: number(row.opened),
        clicked: number(row.clicked),
      },
      scheduled: number(row.scheduled),
      pendingApprovals: number(row.pending),
      unresolvedDeadLetters: number(row.dead_letters),
      recentNotifications: recent.rows,
    };
  }

  public async topics(actor: PermissionContext) {
    const result = await this.database.query(
      `SELECT t.id,t.name,t.slug,t.description,t.is_default AS "isDefault",
              t.is_public AS "isPublic",t.updated_at AS "updatedAt",
              count(dt.device_id) FILTER (WHERE dt.unsubscribed_at IS NULL)::text AS "subscriberCount"
       FROM topics t LEFT JOIN device_topics dt ON dt.topic_id=t.id
       WHERE t.organization_id=$1 AND t.deleted_at IS NULL
       GROUP BY t.id ORDER BY t.is_default DESC,t.name`,
      [actor.organizationId],
    );
    return { data: result.rows };
  }

  public createTopic(input: TopicInput, actor: PermissionContext, request: RequestMetadata) {
    return this.database.transaction(async (client) => {
      const created = await client.query<{ id: string }>(
        `INSERT INTO topics(organization_id,name,slug,description,is_public)
         VALUES($1,$2,$3,$4,$5) RETURNING id`,
        [actor.organizationId, input.name, input.slug, input.description ?? null, input.isPublic],
      );
      const id = created.rows[0]?.id;
      if (!id) throw new NotificationError('INTERNAL_ERROR', 500, 'Topic creation failed.');
      await this.audit(client, actor, request, 'topic.created', 'topic', id, {
        name: input.name,
        slug: input.slug,
      });
      return { id };
    });
  }

  public async segments(actor: PermissionContext) {
    const result = await this.database.query(
      `SELECT id,name,slug,description,rule_tree AS "ruleTree",
              estimated_count::text AS "estimatedCount",estimated_at AS "estimatedAt",
              is_dynamic AS "isDynamic",version,updated_at AS "updatedAt"
       FROM segments WHERE organization_id=$1 AND deleted_at IS NULL ORDER BY name`,
      [actor.organizationId],
    );
    return { data: result.rows };
  }

  public async segment(id: string, actor: PermissionContext) {
    const result = await this.database.query(
      `SELECT id,name,slug,description,rule_tree AS "ruleTree",
              estimated_count::text AS "estimatedCount",estimated_at AS "estimatedAt",
              is_dynamic AS "isDynamic",version,updated_at AS "updatedAt"
       FROM segments WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL`,
      [id, actor.organizationId],
    );
    if (!result.rows[0]) throw new NotificationError('NOT_FOUND', 404, 'Segment was not found.');
    return result.rows[0];
  }

  public createSegment(input: SegmentInput, actor: PermissionContext, request: RequestMetadata) {
    if (actor.actorType !== 'user')
      throw new NotificationError('AUTH_PERMISSION_DENIED', 403, 'Interactive user required.');
    return this.database.transaction(async (client) => {
      const created = await client.query<{ id: string }>(
        `INSERT INTO segments
          (organization_id,name,slug,description,rule_tree,is_dynamic,created_by_user_id)
         VALUES($1,$2,$3,$4,$5::jsonb,$6,$7) RETURNING id`,
        [
          actor.organizationId,
          input.name,
          input.slug,
          input.description ?? null,
          JSON.stringify(input.ruleTree),
          input.isDynamic,
          actor.userId,
        ],
      );
      const id = created.rows[0]?.id;
      if (!id) throw new NotificationError('INTERNAL_ERROR', 500, 'Segment creation failed.');
      await this.audit(client, actor, request, 'segment.created', 'segment', id, {
        name: input.name,
        slug: input.slug,
      });
      return { id, version: 1 };
    });
  }

  public updateSegment(
    id: string,
    input: SegmentInput,
    version: number,
    actor: PermissionContext,
    request: RequestMetadata,
  ) {
    return this.database.transaction(async (client) => {
      const updated = await client.query<{ version: number }>(
        `UPDATE segments SET name=$3,slug=$4,description=$5,rule_tree=$6::jsonb,
           is_dynamic=$7,version=version+1,updated_at=now()
         WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL AND version=$8
         RETURNING version`,
        [
          id,
          actor.organizationId,
          input.name,
          input.slug,
          input.description ?? null,
          JSON.stringify(input.ruleTree),
          input.isDynamic,
          version,
        ],
      );
      if (!updated.rows[0])
        throw new NotificationError('VERSION_CONFLICT', 409, 'Segment changed on the server.');
      await this.audit(client, actor, request, 'segment.updated', 'segment', id, {
        version: updated.rows[0].version,
      });
      return updated.rows[0];
    });
  }

  public async auditLogs(actor: PermissionContext, resourceId?: string) {
    const values: unknown[] = [actor.organizationId];
    const resourceFilter = resourceId ? 'AND resource_id=$2' : '';
    if (resourceId) values.push(resourceId);
    const result = await this.database.query(
      `SELECT id,actor_type AS "actorType",action,resource_type AS "resourceType",
              resource_id AS "resourceId",metadata,created_at AS "createdAt"
       FROM audit_logs WHERE organization_id=$1 ${resourceFilter}
       ORDER BY created_at DESC LIMIT 100`,
      values,
    );
    return { data: result.rows };
  }

  public async migrationOverview(actor: PermissionContext) {
    const result = await this.database.query(
      `SELECT
        COALESCE(rc.environment,'production'::device_environment) environment,
        COALESCE(rc.mode,'legacy_only'::migration_routing_mode) mode,
        COALESCE(rc.canary_percentage,0)::int AS "cohortPercentage",
        COALESCE(rc.emergency_paused,false) AS "emergencyPaused",
        (SELECT count(*)::int FROM migration_records mr
          WHERE mr.organization_id=$1) AS "totalLegacyRecords",
        (SELECT count(*)::int FROM migration_records mr
          WHERE mr.organization_id=$1 AND mr.reconciled_at IS NOT NULL) AS "reconciledRecords",
        (SELECT count(*)::int FROM push_subscriptions ps
          WHERE ps.organization_id=$1 AND ps.status='active' AND ps.deleted_at IS NULL)
          AS "activeNewSubscriptions",
        (SELECT count(*)::int FROM migration_records mr
          WHERE mr.organization_id=$1
            AND mr.classification='requires_application_reregistration')
          AS "mobileReregistrationRequired",
        (SELECT count(*)::int FROM migration_records mr
          WHERE mr.organization_id=$1
            AND mr.classification='requires_browser_resubscription')
          AS "webResubscriptionRequired",
        (SELECT count(*)::int FROM migration_records mr
          WHERE mr.organization_id=$1 AND mr.platform='web' AND mr.reconciled_at IS NOT NULL)
          AS "webReconciled",
        (SELECT count(*)::int FROM migration_records mr
          WHERE mr.organization_id=$1 AND mr.classification IN ('invalid','duplicate'))
          AS "invalidOrDuplicate",
        (SELECT count(*)::int FROM migration_quarantine mq
          JOIN migration_imports mi ON mi.id=mq.import_id
          WHERE mi.organization_id=$1) AS "unresolvedMigrationErrors",
        COALESCE((SELECT jsonb_object_agg(platform,total)
          FROM (SELECT platform::text,count(*)::int total FROM migration_records
            WHERE organization_id=$1 GROUP BY platform) distribution),'{}'::jsonb)
          AS "platformDistribution",
        COALESCE((SELECT jsonb_object_agg(app_version,total)
          FROM (SELECT app_version,count(*)::int total FROM migration_records
            WHERE organization_id=$1 AND app_version IS NOT NULL GROUP BY app_version) versions),
          '{}'::jsonb) AS "appVersionDistribution",
        (SELECT count(*)::int FROM migration_send_ledger ml
          WHERE ml.organization_id=$1 AND ml.provider='new_platform'
            AND ml.status='accepted') AS "newPlatformAccepted",
        (SELECT count(*)::int FROM migration_send_ledger ml
          WHERE ml.organization_id=$1 AND ml.provider='new_platform'
            AND ml.status='failed') AS "newPlatformFailed"
       FROM (SELECT 1) seed
       LEFT JOIN LATERAL (
         SELECT * FROM migration_routing_configs
          WHERE organization_id=$1
          ORDER BY (environment='production') DESC LIMIT 1
       ) rc ON true`,
      [actor.organizationId],
    );
    const evidence = await this.database.query(
      `SELECT cohort_percentage AS "cohortPercentage",accepted,gate_results AS "gateResults",
              evidence_reference AS "evidenceReference",reviewed_at AS "reviewedAt"
         FROM migration_acceptance_evidence
        WHERE organization_id=$1 ORDER BY reviewed_at DESC LIMIT 10`,
      [actor.organizationId],
    );
    return {
      ...(result.rows[0] ?? {}),
      acceptanceEvidence: evidence.rows,
      semantics: {
        accepted: 'Provider acceptance is not confirmed device delivery.',
        openedClicked: 'Compared only where event semantics and attribution windows match.',
      },
    };
  }

  private async audit(
    client: PoolClient,
    actor: PermissionContext,
    request: RequestMetadata,
    action: string,
    resourceType: string,
    resourceId: string,
    metadata: Readonly<Record<string, string | number | boolean>>,
  ) {
    const [userId, apiKeyId, actorType] = actorColumns(actor);
    await client.query(
      `INSERT INTO audit_logs
        (organization_id,actor_user_id,actor_api_key_id,actor_type,action,resource_type,
         resource_id,request_id,ip_address,user_agent,metadata)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,
      [
        actor.organizationId,
        userId,
        apiKeyId,
        actorType,
        action,
        resourceType,
        resourceId,
        request.requestId,
        request.ipAddress,
        request.userAgent,
        JSON.stringify(metadata),
      ],
    );
  }
}
