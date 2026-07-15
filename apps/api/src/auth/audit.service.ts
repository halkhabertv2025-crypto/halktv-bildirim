import { Injectable } from '@nestjs/common';
import { DatabaseService } from './database.service.js';
import type { PermissionContext, RequestMetadata } from './auth.types.js';

export interface AuditInput {
  readonly organizationId: string;
  readonly actorUserId?: string;
  readonly actorApiKeyId?: string;
  readonly actorType: 'user' | 'api_key' | 'system';
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
}

interface SecurityInput {
  readonly organizationId?: string;
  readonly userId?: string;
  readonly eventType: string;
  readonly severity: 'low' | 'medium' | 'high' | 'critical';
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

@Injectable()
export class AuditService {
  public constructor(private readonly database: DatabaseService) {}

  public async audit(input: AuditInput, request: RequestMetadata): Promise<void> {
    await this.database.query(
      `INSERT INTO audit_logs
        (organization_id, actor_user_id, actor_api_key_id, actor_type, action, resource_type,
         resource_id, request_id, ip_address, user_agent, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
      [
        input.organizationId,
        input.actorUserId ?? null,
        input.actorApiKeyId ?? null,
        input.actorType,
        input.action,
        input.resourceType,
        input.resourceId ?? null,
        request.requestId,
        request.ipAddress,
        request.userAgent,
        JSON.stringify(input.metadata ?? {}),
      ],
    );
  }

  public async security(input: SecurityInput, request: RequestMetadata): Promise<void> {
    await this.database.query(
      `INSERT INTO security_events
        (organization_id, user_id, event_type, severity, ip_address,
         user_agent, details, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now())`,
      [
        input.organizationId ?? null,
        input.userId ?? null,
        input.eventType,
        input.severity,
        request.ipAddress,
        request.userAgent,
        JSON.stringify(input.details ?? {}),
      ],
    );
  }

  public permissionDenied(
    context: PermissionContext,
    missingPermissions: readonly string[],
    request: RequestMetadata,
  ): Promise<void> {
    const actor =
      context.actorType === 'user'
        ? { actorUserId: context.userId, actorType: 'user' as const }
        : { actorApiKeyId: context.apiKeyId, actorType: 'api_key' as const };
    return Promise.all([
      this.audit(
        {
          organizationId: context.organizationId,
          ...actor,
          action: 'auth.permission_denied',
          resourceType: 'permission',
          metadata: { missingPermissions: missingPermissions.join(',') },
        },
        request,
      ),
      this.security(
        {
          organizationId: context.organizationId,
          ...(context.actorType === 'user' ? { userId: context.userId } : {}),
          eventType: 'permission_denied',
          severity: 'medium',
          details: { missingPermissions: missingPermissions.join(',') },
        },
        request,
      ),
    ]).then(() => undefined);
  }
}
