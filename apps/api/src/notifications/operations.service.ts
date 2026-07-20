import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { NOTIFICATION_QUEUES } from '@pulse/shared';
import type { PermissionContext, RequestMetadata } from '../auth/auth.types.js';
import { APP_CONFIG, type AuthConfig } from '../auth/auth.types.js';
import { DatabaseService } from '../auth/database.service.js';
import { NotificationError } from './notification.types.js';

@Injectable()
export class OperationsService implements OnModuleDestroy {
  private queues: readonly Queue[] | undefined;
  public constructor(
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
    private readonly database: DatabaseService,
  ) {}

  private getQueues(): readonly Queue[] {
    if (this.queues) return this.queues;
    const connection = { url: this.config.REDIS_URL };
    this.queues = NOTIFICATION_QUEUES.map((name) => {
      const queue = new Queue(name, { connection });
      queue.on('error', () => undefined);
      return queue;
    });
    return this.queues;
  }

  public async queueHealth() {
    return {
      data: await Promise.all(
        this.getQueues().map(async (queue) => ({
          name: queue.name,
          counts: await queue.getJobCounts('waiting', 'active', 'delayed', 'failed'),
        })),
      ),
    };
  }
  public async deadLetters(actor: PermissionContext) {
    const result = await this.database.query(
      `SELECT id,source_queue,job_name,job_key,error_code,error_message,attempts,failed_at,resolved_at,created_at FROM dead_letter_items WHERE organization_id=$1 ORDER BY failed_at DESC LIMIT 100`,
      [actor.organizationId],
    );
    return { data: result.rows };
  }
  public async requeue(
    id: string,
    reason: string | undefined,
    actor: PermissionContext,
    metadata: RequestMetadata,
  ) {
    return this.database.transaction(async (client) => {
      const result = await client.query<{
        source_queue: string;
        job_name: string;
        job_key: string | null;
      }>(
        `SELECT source_queue,job_name,job_key FROM dead_letter_items WHERE id=$1 AND organization_id=$2 AND resolved_at IS NULL FOR UPDATE`,
        [id, actor.organizationId],
      );
      const item = result.rows[0];
      if (!item) throw new NotificationError('NOT_FOUND', 404, 'Dead-letter item was not found.');
      const userId = actor.actorType === 'user' ? actor.userId : null;
      await client.query(
        `UPDATE dead_letter_items SET resolved_at=now(),resolved_by_user_id=$2,resolution_note=$3 WHERE id=$1`,
        [id, userId, reason ?? 'Requeued'],
      );
      await client.query(
        `INSERT INTO audit_logs(organization_id,actor_user_id,actor_api_key_id,actor_type,action,resource_type,resource_id,request_id,ip_address,user_agent,metadata) VALUES($1,$2,$3,$4,'deadletter.requeued','dead_letter_item',$5,$6,$7,$8,$9::jsonb)`,
        [
          actor.organizationId,
          userId,
          actor.actorType === 'api_key' ? actor.apiKeyId : null,
          actor.actorType,
          id,
          metadata.requestId,
          metadata.ipAddress,
          metadata.userAgent,
          JSON.stringify({ reason: reason ?? 'Requeued' }),
        ],
      );
      await client.query(
        `INSERT INTO outbox_events
          (organization_id,aggregate_type,aggregate_id,event_type,payload)
         VALUES($1,'dead_letter_item',$2,'deadletter.recovery_requested',$3::jsonb)`,
        [actor.organizationId, id, JSON.stringify({ deadLetterId: id })],
      );
      return { id, status: 'requeued' };
    });
  }
  public async onModuleDestroy() {
    await Promise.all((this.queues ?? []).map((queue) => queue.close().catch(() => undefined)));
  }
}
