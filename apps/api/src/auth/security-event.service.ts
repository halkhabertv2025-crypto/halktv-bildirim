import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from './audit.service.js';
import { DatabaseService } from './database.service.js';
import { AuthError, type RequestMetadata, type UserPermissionContext } from './auth.types.js';

@Injectable()
export class SecurityEventService {
  public constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  public async list(
    context: UserPermissionContext,
    rawLimit: string | undefined,
  ): Promise<readonly Record<string, unknown>[]> {
    this.assertReader(context);
    const parsed = z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .safeParse(rawLimit ?? 50);
    if (!parsed.success) {
      throw new AuthError('AUTH_PERMISSION_DENIED', 422, 'Security event limit is invalid.');
    }
    const result = await this.database.query<{
      id: string;
      event_type: string;
      severity: string;
      ip_address: string | null;
      user_agent: string | null;
      details: Record<string, unknown>;
      occurred_at: Date;
      acknowledged_at: Date | null;
      acknowledged_by_user_id: string | null;
    }>(
      `SELECT id, event_type, severity, ip_address::text, user_agent, details,
              occurred_at, acknowledged_at, acknowledged_by_user_id
         FROM security_events
        WHERE organization_id = $1
        ORDER BY occurred_at DESC
        LIMIT $2`,
      [context.organizationId, parsed.data],
    );
    return result.rows.map((row) => ({
      id: row.id,
      eventType: row.event_type,
      severity: row.severity,
      ipAddress: row.ip_address,
      userAgent: row.user_agent,
      details: row.details,
      occurredAt: row.occurred_at,
      acknowledgedAt: row.acknowledged_at,
      acknowledgedByUserId: row.acknowledged_by_user_id,
    }));
  }

  public async acknowledge(
    context: UserPermissionContext,
    id: string,
    metadata: RequestMetadata,
  ): Promise<void> {
    this.assertReader(context);
    if (!z.uuid().safeParse(id).success) {
      throw new AuthError('AUTH_PERMISSION_DENIED', 404, 'Security event was not found.');
    }
    const result = await this.database.query(
      `UPDATE security_events
          SET acknowledged_at = COALESCE(acknowledged_at, now()),
              acknowledged_by_user_id = COALESCE(acknowledged_by_user_id, $3)
        WHERE id = $1 AND organization_id = $2`,
      [id, context.organizationId, context.userId],
    );
    if (result.rowCount !== 1) {
      throw new AuthError('AUTH_PERMISSION_DENIED', 404, 'Security event was not found.');
    }
    await this.audit.audit(
      {
        organizationId: context.organizationId,
        actorUserId: context.userId,
        actorType: 'user',
        action: 'security_event.acknowledge',
        resourceType: 'security_event',
        resourceId: id,
      },
      metadata,
    );
  }

  private assertReader(context: UserPermissionContext): void {
    if (!context.permissions.has('audit.read')) {
      throw new AuthError('AUTH_PERMISSION_DENIED', 403, 'Permission denied.');
    }
  }
}
