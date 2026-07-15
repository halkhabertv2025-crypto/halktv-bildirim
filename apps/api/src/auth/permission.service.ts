import { Injectable } from '@nestjs/common';
import { DatabaseService } from './database.service.js';
import { AuthError, type PermissionContext, type UserPermissionContext } from './auth.types.js';

export const PRIVILEGED_PERMISSIONS = new Set([
  'notifications.send',
  'notifications.approve',
  'api_keys.manage',
  'settings.manage',
  'users.manage',
]);

interface PermissionRow {
  readonly role_slug: string;
  readonly permission_code: string | null;
}

interface SessionIdentityRow {
  readonly session_id: string;
  readonly user_id: string;
  readonly organization_id: string;
  readonly session_expires_at: Date;
  readonly session_last_used_at: Date | null;
  readonly session_created_at: Date;
  readonly mfa_authenticated_at: Date | null;
  readonly revoked_at: Date | null;
  readonly user_status: string;
  readonly user_deleted_at: Date | null;
  readonly organization_status: string;
  readonly organization_deleted_at: Date | null;
}

@Injectable()
export class PermissionService {
  public constructor(private readonly database: DatabaseService) {}

  public async resolve(
    userId: string,
    organizationId: string,
    sessionId: string,
    assurance: {
      readonly mfaAuthenticatedAt?: Date | null;
      readonly amr?: readonly string[];
      readonly authTime?: number;
    } = {},
  ): Promise<UserPermissionContext> {
    const result = await this.database.query<PermissionRow>(
      `SELECT r.slug AS role_slug, p.code AS permission_code
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id AND r.organization_id = u.organization_id
         LEFT JOIN role_permissions rp ON rp.role_id = r.id
         LEFT JOIN permissions p ON p.id = rp.permission_id
        WHERE u.id = $1 AND u.organization_id = $2 AND u.deleted_at IS NULL`,
      [userId, organizationId],
    );
    const roles = new Set<string>();
    const permissions = new Set<string>();
    for (const row of result.rows) {
      roles.add(row.role_slug);
      if (row.permission_code) {
        permissions.add(row.permission_code);
      }
    }
    return {
      actorType: 'user',
      userId,
      organizationId,
      sessionId,
      roles: [...roles].sort(),
      permissions,
      mfaAuthenticatedAt: assurance.mfaAuthenticatedAt ?? null,
      amr: assurance.amr ?? ['pwd'],
      authTime: assurance.authTime ?? Math.floor(Date.now() / 1000),
    };
  }

  public async authenticateSession(
    sessionId: string,
    expectedUserId: string,
    expectedOrganizationId: string,
    idleLifetimeSeconds: number,
  ): Promise<UserPermissionContext> {
    const result = await this.database.query<SessionIdentityRow>(
      `SELECT s.id AS session_id, u.id AS user_id, u.organization_id,
              s.expires_at AS session_expires_at, s.last_used_at AS session_last_used_at,
              s.created_at AS session_created_at, s.mfa_authenticated_at,
              s.revoked_at, u.status AS user_status, u.deleted_at AS user_deleted_at,
              o.status AS organization_status, o.deleted_at AS organization_deleted_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         JOIN organizations o ON o.id = u.organization_id
        WHERE s.id = $1`,
      [sessionId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new AuthError('AUTH_SESSION_REVOKED', 401, 'Authentication session is not active.');
    }
    if (
      row.user_id !== expectedUserId ||
      row.organization_id !== expectedOrganizationId ||
      row.revoked_at ||
      row.session_expires_at.getTime() <= Date.now()
    ) {
      throw new AuthError('AUTH_SESSION_REVOKED', 401, 'Authentication session is not active.');
    }
    const idleReference = row.session_last_used_at ?? new Date();
    if (idleReference.getTime() + idleLifetimeSeconds * 1000 <= Date.now()) {
      throw new AuthError('AUTH_SESSION_REVOKED', 401, 'Authentication session is not active.');
    }
    if (row.user_deleted_at || row.user_status !== 'active') {
      throw new AuthError('AUTH_ACCOUNT_DISABLED', 401, 'Authentication account is unavailable.');
    }
    if (row.organization_deleted_at || row.organization_status !== 'active') {
      throw new AuthError('AUTH_TOKEN_INVALID', 401, 'Access token is invalid.');
    }
    return this.resolve(row.user_id, row.organization_id, row.session_id, {
      mfaAuthenticatedAt: row.mfa_authenticated_at,
      amr: row.mfa_authenticated_at ? ['pwd', 'otp'] : ['pwd'],
      authTime: Math.floor(row.session_created_at.getTime() / 1000),
    });
  }

  public hasAll(context: PermissionContext, required: readonly string[]): boolean {
    return required.every((permission) => context.permissions.has(permission));
  }

  public requiresMfa(context: PermissionContext): boolean {
    return [...context.permissions].some((permission) => PRIVILEGED_PERMISSIONS.has(permission));
  }
}
