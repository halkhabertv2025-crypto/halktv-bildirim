import { createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from './audit.service.js';
import { CidrRepository } from './cidr.repository.js';
import { DatabaseService } from './database.service.js';
import { validateCidrs } from './ip-policy.service.js';
import {
  APP_CONFIG,
  AuthError,
  type ApiKeyPermissionContext,
  type AuthConfig,
  type RequestMetadata,
  type UserPermissionContext,
} from './auth.types.js';

export const API_KEY_SCOPES = new Set([
  'notifications.read',
  'notifications.create',
  'notifications.approve',
  'notifications.send',
  'notifications.cancel',
  'devices.read',
  'devices.manage',
  'segments.read',
  'segments.manage',
  'analytics.read',
  'users.manage',
  'api_keys.manage',
  'settings.manage',
  'audit.read',
  'audit.export',
  'operations.manage',
]);

const keyPattern = /^hktv_live_[0-9a-f]{6}_[A-Za-z0-9_-]{43}$/;
const createSchema = z.object({
  name: z.string().trim().min(1).max(160),
  scopes: z.array(z.string()).min(1).max(API_KEY_SCOPES.size),
  allowedIps: z.array(z.string().trim().min(1).max(64)).max(100).default([]),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
});

interface ApiKeyRow {
  readonly id: string;
  readonly organization_id: string;
  readonly name: string;
  readonly key_prefix: string;
  readonly key_hash: string;
  readonly status: string;
  readonly scopes: string[];
  readonly allowed_ips: string[];
  readonly expires_at: Date | null;
  readonly last_used_at: Date | null;
  readonly created_by_user_id: string;
  readonly created_at: Date;
  readonly revoked_at: Date | null;
  readonly deleted_at: Date | null;
  readonly organization_status?: string;
  readonly organization_deleted_at?: Date | null;
}

@Injectable()
export class ApiKeyService {
  public constructor(
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
    private readonly database: DatabaseService,
    private readonly cidrs: CidrRepository,
    private readonly audit: AuditService,
  ) {}

  public parse(value: string): boolean {
    return keyPattern.test(value);
  }

  public hash(value: string): string {
    return createHmac('sha256', this.config.API_KEY_HMAC_SECRET).update(value).digest('hex');
  }

  public async create(
    context: UserPermissionContext,
    input: unknown,
    metadata: RequestMetadata,
  ): Promise<Record<string, unknown>> {
    this.assertManager(context);
    const parsed = createSchema.safeParse(input);
    if (!parsed.success) {
      throw new AuthError('AUTH_API_KEY_INVALID', 422, 'API key request is invalid.');
    }
    const scopes = [...new Set(parsed.data.scopes)].sort();
    if (scopes.some((scope) => !API_KEY_SCOPES.has(scope))) {
      throw new AuthError('AUTH_API_KEY_SCOPE_DENIED', 422, 'API key scope is invalid.');
    }
    if (!validateCidrs(parsed.data.allowedIps)) {
      throw new AuthError('AUTH_IP_DENIED', 422, 'IP allowlist contains an invalid CIDR.');
    }
    const expiresAt = parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) {
      throw new AuthError('AUTH_API_KEY_INVALID', 422, 'API key expiry must be in the future.');
    }
    const issued = this.generate();
    const result = await this.database.query<ApiKeyRow>(
      `INSERT INTO api_keys
        (organization_id, name, key_prefix, key_hash, scopes, allowed_ips,
         expires_at, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5::text[], $6::inet[], $7, $8)
       RETURNING *, allowed_ips::text[]`,
      [
        context.organizationId,
        parsed.data.name,
        issued.prefix,
        this.hash(issued.secret),
        scopes,
        parsed.data.allowedIps,
        expiresAt,
        context.userId,
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error('API key could not be created.');
    await this.recordUser('api_key_created', 'auth.api_key_created', context, row.id, metadata);
    return { ...this.publicRow(row), secret: issued.secret };
  }

  public async list(context: UserPermissionContext): Promise<readonly Record<string, unknown>[]> {
    this.assertManager(context);
    const result = await this.database.query<ApiKeyRow>(
      `SELECT *, allowed_ips::text[] FROM api_keys
        WHERE organization_id = $1 AND deleted_at IS NULL
        ORDER BY created_at DESC`,
      [context.organizationId],
    );
    return result.rows.map((row) => this.publicRow(row));
  }

  public async get(context: UserPermissionContext, id: string): Promise<Record<string, unknown>> {
    this.assertManager(context);
    return this.publicRow(await this.findOwned(context.organizationId, id));
  }

  public async rotate(
    context: UserPermissionContext,
    id: string,
    metadata: RequestMetadata,
  ): Promise<Record<string, unknown>> {
    this.assertManager(context);
    await this.findOwned(context.organizationId, id);
    const issued = this.generate();
    const result = await this.database.query<ApiKeyRow>(
      `UPDATE api_keys
          SET key_prefix = $3, key_hash = $4, status = 'active', revoked_at = NULL,
              last_used_at = NULL
        WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL
        RETURNING *, allowed_ips::text[]`,
      [id, context.organizationId, issued.prefix, this.hash(issued.secret)],
    );
    const row = result.rows[0];
    if (!row) throw new AuthError('AUTH_API_KEY_INVALID', 404, 'API key was not found.');
    await this.recordUser('api_key_rotated', 'auth.api_key_rotated', context, id, metadata);
    return { ...this.publicRow(row), secret: issued.secret };
  }

  public async revoke(
    context: UserPermissionContext,
    id: string,
    metadata: RequestMetadata,
  ): Promise<void> {
    this.assertManager(context);
    const result = await this.database.query(
      `UPDATE api_keys SET status = 'revoked', revoked_at = COALESCE(revoked_at, now())
        WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [id, context.organizationId],
    );
    if (result.rowCount !== 1) {
      throw new AuthError('AUTH_API_KEY_INVALID', 404, 'API key was not found.');
    }
    await this.recordUser('api_key_revoked', 'auth.api_key_revoked', context, id, metadata);
  }

  public async remove(
    context: UserPermissionContext,
    id: string,
    metadata: RequestMetadata,
  ): Promise<void> {
    this.assertManager(context);
    const result = await this.database.query(
      `UPDATE api_keys
          SET status = 'revoked', revoked_at = COALESCE(revoked_at, now()), deleted_at = now()
        WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [id, context.organizationId],
    );
    if (result.rowCount !== 1) {
      throw new AuthError('AUTH_API_KEY_INVALID', 404, 'API key was not found.');
    }
    await this.recordUser('api_key_revoked', 'auth.api_key_deleted', context, id, metadata);
  }

  public async authenticate(
    rawKey: string,
    metadata: RequestMetadata,
  ): Promise<ApiKeyPermissionContext> {
    if (!this.parse(rawKey)) return this.reject(metadata, 'malformed');
    const result = await this.database.query<ApiKeyRow>(
      `SELECT k.*, k.allowed_ips::text[], o.status AS organization_status,
              o.deleted_at AS organization_deleted_at
         FROM api_keys k
         JOIN organizations o ON o.id = k.organization_id
        WHERE k.key_hash = $1
        LIMIT 1`,
      [this.hash(rawKey)],
    );
    const row = result.rows[0];
    if (
      !row ||
      row.deleted_at ||
      row.revoked_at ||
      row.status !== 'active' ||
      row.organization_status !== 'active' ||
      row.organization_deleted_at ||
      (row.expires_at?.getTime() ?? Number.POSITIVE_INFINITY) <= Date.now()
    ) {
      return this.reject(metadata, row ? 'inactive' : 'unknown', row);
    }
    if (row.allowed_ips.length > 0) {
      if (
        !metadata.ipAddress ||
        !(await this.cidrs.matchesAny(metadata.ipAddress, row.allowed_ips))
      ) {
        return this.rejectIp(metadata, row);
      }
    }
    if (metadata.ipAddress) {
      const organizationPolicy = await this.cidrs.matchesOrganizationApiPolicy(
        row.organization_id,
        metadata.ipAddress,
      );
      if (organizationPolicy.configured && !organizationPolicy.matches) {
        return this.rejectIp(metadata, row);
      }
    } else {
      const configured = await this.database.query<{ configured: boolean }>(
        `SELECT EXISTS(SELECT 1 FROM ip_allowlist_entries
          WHERE organization_id = $1 AND applies_to_api AND enabled) AS configured`,
        [row.organization_id],
      );
      if (configured.rows[0]?.configured) return this.rejectIp(metadata, row);
    }
    await this.database.query(
      `UPDATE api_keys SET last_used_at = now()
        WHERE id = $1 AND (last_used_at IS NULL OR
          last_used_at < now() - ($2 * interval '1 second'))`,
      [row.id, this.config.API_KEY_LAST_USED_THROTTLE_SECONDS],
    );
    await this.audit.audit(
      {
        organizationId: row.organization_id,
        actorApiKeyId: row.id,
        actorType: 'api_key',
        action: 'auth.api_key_used',
        resourceType: 'api_key',
        resourceId: row.id,
      },
      metadata,
    );
    return {
      actorType: 'api_key',
      apiKeyId: row.id,
      keyPrefix: row.key_prefix,
      userId: null,
      sessionId: null,
      organizationId: row.organization_id,
      roles: [],
      permissions: new Set(row.scopes),
    };
  }

  public assertManager(context: UserPermissionContext): void {
    if (!context.permissions.has('api_keys.manage')) {
      throw new AuthError('AUTH_PERMISSION_DENIED', 403, 'Permission denied.');
    }
    if (!context.mfaAuthenticatedAt) {
      throw new AuthError('AUTH_MFA_REQUIRED', 403, 'MFA authentication is required.');
    }
  }

  private generate(): { readonly secret: string; readonly prefix: string } {
    const prefix = `hktv_live_${randomBytes(3).toString('hex')}`;
    return { prefix, secret: `${prefix}_${randomBytes(32).toString('base64url')}` };
  }

  private async findOwned(organizationId: string, id: string): Promise<ApiKeyRow> {
    if (!z.uuid().safeParse(id).success) {
      throw new AuthError('AUTH_API_KEY_INVALID', 404, 'API key was not found.');
    }
    const result = await this.database.query<ApiKeyRow>(
      `SELECT *, allowed_ips::text[] FROM api_keys
        WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [id, organizationId],
    );
    const row = result.rows[0];
    if (!row) throw new AuthError('AUTH_API_KEY_INVALID', 404, 'API key was not found.');
    return row;
  }

  private publicRow(row: ApiKeyRow): Record<string, unknown> {
    return {
      id: row.id,
      organizationId: row.organization_id,
      name: row.name,
      keyPrefix: row.key_prefix,
      status: row.status,
      scopes: row.scopes,
      allowedIps: row.allowed_ips,
      expiresAt: row.expires_at,
      lastUsedAt: row.last_used_at,
      createdByUserId: row.created_by_user_id,
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
    };
  }

  private async reject(metadata: RequestMetadata, reason: string, row?: ApiKeyRow): Promise<never> {
    await this.audit.security(
      {
        ...(row ? { organizationId: row.organization_id } : {}),
        eventType: 'api_key_rejected',
        severity: 'high',
        details: { reason },
      },
      metadata,
    );
    throw new AuthError('AUTH_API_KEY_INVALID', 401, 'API key is invalid.');
  }

  private async rejectIp(metadata: RequestMetadata, row: ApiKeyRow): Promise<never> {
    await this.audit.security(
      {
        organizationId: row.organization_id,
        eventType: 'ip_allowlist_rejected',
        severity: 'high',
        details: { apiKeyId: row.id },
      },
      metadata,
    );
    throw new AuthError('AUTH_IP_DENIED', 403, 'Client IP is not allowed.');
  }

  private recordUser(
    eventType: string,
    action: string,
    context: UserPermissionContext,
    id: string,
    metadata: RequestMetadata,
  ): Promise<void> {
    return Promise.all([
      this.audit.audit(
        {
          organizationId: context.organizationId,
          actorUserId: context.userId,
          actorType: 'user',
          action,
          resourceType: 'api_key',
          resourceId: id,
        },
        metadata,
      ),
      this.audit.security(
        {
          organizationId: context.organizationId,
          userId: context.userId,
          eventType,
          severity: 'medium',
          details: { apiKeyId: id },
        },
        metadata,
      ),
    ]).then(() => undefined);
  }
}
