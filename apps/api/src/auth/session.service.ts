import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuditService } from './audit.service.js';
import { DatabaseService } from './database.service.js';
import { PermissionService } from './permission.service.js';
import { TokenService } from './token.service.js';
import {
  APP_CONFIG,
  AuthError,
  type AuthConfig,
  type IssuedSession,
  type RequestMetadata,
} from './auth.types.js';

interface RefreshSessionRow {
  readonly id: string;
  readonly user_id: string;
  readonly family_id: string;
  readonly expires_at: Date;
  readonly created_at: Date;
  readonly last_used_at: Date | null;
  readonly revoked_at: Date | null;
  readonly revoke_reason: string | null;
  readonly organization_id: string;
  readonly user_status: string;
  readonly user_deleted_at: Date | null;
  readonly organization_status: string;
  readonly mfa_authenticated_at: Date | null;
}

export interface RefreshResult {
  readonly userId: string;
  readonly organizationId: string;
  readonly roles: readonly string[];
  readonly accessToken: string;
  readonly session: IssuedSession;
}

@Injectable()
export class SessionService {
  public constructor(
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
    private readonly database: DatabaseService,
    private readonly tokenService: TokenService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
  ) {}

  public create(
    userId: string,
    metadata: RequestMetadata,
    client?: PoolClient,
    familyId: string = randomUUID(),
    absoluteExpiresAt = new Date(
      Date.now() + this.config.REFRESH_TOKEN_ABSOLUTE_TTL_SECONDS * 1000,
    ),
    mfaAuthenticatedAt: Date | null = null,
  ): Promise<IssuedSession> {
    const refreshToken = this.tokenService.generateRefreshToken();
    const sessionId = randomUUID();
    const values = [
      sessionId,
      userId,
      this.tokenService.hashRefreshToken(refreshToken),
      familyId,
      metadata.userAgent,
      metadata.ipAddress,
      absoluteExpiresAt,
      mfaAuthenticatedAt,
    ];
    const statement = `INSERT INTO sessions
          (id, user_id, refresh_token_hash, family_id, user_agent, ip_address, expires_at,
           mfa_authenticated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7,
           CASE WHEN $8::timestamptz IS NULL THEN NULL ELSE now() END)`;
    const insert = client
      ? client.query(statement, values)
      : this.database.query(statement, values);
    return insert.then(() => ({
      sessionId,
      familyId,
      refreshToken,
      expiresAt: absoluteExpiresAt,
      mfaAuthenticatedAt,
    }));
  }

  public async refresh(refreshToken: string, metadata: RequestMetadata): Promise<RefreshResult> {
    const tokenHash = this.tokenService.hashRefreshToken(refreshToken);
    const lookup = await this.database.query<RefreshSessionRow>(
      `SELECT s.id, s.user_id, s.family_id, s.expires_at, s.created_at,
              s.last_used_at, s.revoked_at, s.revoke_reason,
              u.organization_id, u.status AS user_status,
              u.deleted_at AS user_deleted_at, o.status AS organization_status,
              s.mfa_authenticated_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         JOIN organizations o ON o.id = u.organization_id
        WHERE s.refresh_token_hash = $1`,
      [tokenHash],
    );
    const existing = lookup.rows[0];
    if (!existing) {
      throw new AuthError('AUTH_TOKEN_INVALID', 401, 'Refresh token is invalid.');
    }
    if (existing.revoked_at) {
      if (existing.revoke_reason === 'rotated') {
        await this.database.query(
          `UPDATE sessions
              SET revoked_at = COALESCE(revoked_at, now()), revoke_reason = 'family_reuse'
            WHERE family_id = $1 AND revoked_at IS NULL`,
          [existing.family_id],
        );
        await Promise.all([
          this.audit.audit(
            {
              organizationId: existing.organization_id,
              actorUserId: existing.user_id,
              actorType: 'user',
              action: 'auth.refresh_reuse',
              resourceType: 'session_family',
              resourceId: existing.family_id,
            },
            metadata,
          ),
          this.audit.security(
            {
              organizationId: existing.organization_id,
              userId: existing.user_id,
              eventType: 'refresh_token_reuse',
              severity: 'critical',
              details: { familyId: existing.family_id },
            },
            metadata,
          ),
        ]);
        throw new AuthError('AUTH_REFRESH_REUSED', 401, 'Refresh token reuse was detected.');
      }
      throw new AuthError('AUTH_SESSION_REVOKED', 401, 'Authentication session is revoked.');
    }
    const idleReference = existing.last_used_at ?? existing.created_at;
    if (
      existing.expires_at.getTime() <= Date.now() ||
      idleReference.getTime() + this.config.REFRESH_TOKEN_IDLE_TTL_SECONDS * 1000 <= Date.now()
    ) {
      await this.database.query(
        `UPDATE sessions SET revoked_at = now(), revoke_reason = 'expired'
          WHERE id = $1 AND revoked_at IS NULL`,
        [existing.id],
      );
      throw new AuthError('AUTH_TOKEN_EXPIRED', 401, 'Refresh token has expired.');
    }
    if (existing.user_deleted_at || existing.user_status !== 'active') {
      throw new AuthError('AUTH_ACCOUNT_DISABLED', 401, 'Authentication account is unavailable.');
    }
    if (existing.organization_status !== 'active') {
      throw new AuthError('AUTH_TOKEN_INVALID', 401, 'Refresh token is invalid.');
    }

    const session = await this.database.transaction(async (client) => {
      const rotated = await client.query(
        `UPDATE sessions
            SET revoked_at = now(), revoke_reason = 'rotated', last_used_at = now()
          WHERE id = $1 AND revoked_at IS NULL`,
        [existing.id],
      );
      if (rotated.rowCount !== 1) {
        throw new AuthError('AUTH_SESSION_REVOKED', 401, 'Authentication session is revoked.');
      }
      return this.create(
        existing.user_id,
        metadata,
        client,
        existing.family_id,
        existing.expires_at,
        existing.mfa_authenticated_at,
      );
    });
    const context = await this.permissions.resolve(
      existing.user_id,
      existing.organization_id,
      session.sessionId,
    );
    const accessToken = await this.tokenService.sign({
      sub: context.userId,
      org: context.organizationId,
      sid: context.sessionId,
      roles: context.roles,
      permissionsVersion: 1,
      mfa: Boolean(session.mfaAuthenticatedAt),
      amr: session.mfaAuthenticatedAt ? ['pwd', 'otp'] : ['pwd'],
      authTime: Math.floor(existing.created_at.getTime() / 1000),
    });
    await Promise.all([
      this.audit.audit(
        {
          organizationId: context.organizationId,
          actorUserId: context.userId,
          actorType: 'user',
          action: 'auth.refresh',
          resourceType: 'session',
          resourceId: session.sessionId,
        },
        metadata,
      ),
      this.audit.security(
        {
          organizationId: context.organizationId,
          userId: context.userId,
          eventType: 'refresh_success',
          severity: 'low',
        },
        metadata,
      ),
    ]);
    return {
      userId: context.userId,
      organizationId: context.organizationId,
      roles: context.roles,
      accessToken,
      session,
    };
  }
}
