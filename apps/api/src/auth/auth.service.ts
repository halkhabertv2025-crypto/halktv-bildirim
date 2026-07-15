import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from './audit.service.js';
import { DatabaseService } from './database.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordService } from './password.service.js';
import { PermissionService } from './permission.service.js';
import { RateLimitService } from './rate-limit.service.js';
import { SessionService, type RefreshResult } from './session.service.js';
import { TokenService } from './token.service.js';
import {
  APP_CONFIG,
  AuthError,
  type AuthConfig,
  type PermissionContext,
  type RequestMetadata,
  type UserPermissionContext,
} from './auth.types.js';

const loginSchema = z
  .object({
    email: z.email().max(320),
    password: z.string().min(1).max(128),
    mfaCode: z.string().min(1).max(64).optional(),
    recoveryCode: z.string().min(1).max(64).optional(),
  })
  .refine((value) => !(value.mfaCode && value.recoveryCode));

const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(1).max(128),
});

interface LoginUserRow {
  readonly id: string;
  readonly organization_id: string;
  readonly email: string;
  readonly display_name: string;
  readonly password_hash: string | null;
  readonly status: string;
  readonly locked_until: Date | null;
  readonly organization_status: string;
}

interface CurrentUserRow {
  readonly email: string;
  readonly display_name: string;
  readonly status: string;
}

export interface AuthTokensResponse {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly refreshToken: string;
  readonly refreshExpiresAt: Date;
  readonly mfa: boolean;
  readonly user: {
    readonly id: string;
    readonly organizationId: string;
    readonly email?: string;
    readonly displayName?: string;
    readonly roles: readonly string[];
  };
}

@Injectable()
export class AuthService {
  public constructor(
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
    private readonly database: DatabaseService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
    private readonly permissions: PermissionService,
    private readonly rateLimits: RateLimitService,
    private readonly audit: AuditService,
    private readonly mfa: MfaService,
  ) {}

  public async login(input: unknown, metadata: RequestMetadata): Promise<AuthTokensResponse> {
    const parsed = loginSchema.safeParse(input);
    if (!parsed.success) {
      throw new AuthError('AUTH_INVALID_CREDENTIALS', 401, 'Email or password is invalid.');
    }
    const normalizedEmail = parsed.data.email.trim().toLowerCase();
    const attemptCount = await this.rateLimits.consumeLoginAttempt(
      metadata.ipAddress ?? 'unknown',
      normalizedEmail,
    );
    const result = await this.database.query<LoginUserRow>(
      `SELECT u.id, u.organization_id, u.email::text, u.display_name, u.password_hash,
              u.status, u.locked_until, o.status AS organization_status
         FROM users u
         JOIN organizations o ON o.id = u.organization_id
        WHERE u.email = $1::citext AND u.deleted_at IS NULL
        LIMIT 1`,
      [normalizedEmail],
    );
    const user = result.rows[0];
    if (!user?.password_hash) {
      await this.passwords.verifyDummy(parsed.data.password);
      await this.audit.security(
        { eventType: 'login_failed', severity: 'medium', details: { reason: 'invalid' } },
        metadata,
      );
      throw new AuthError('AUTH_INVALID_CREDENTIALS', 401, 'Email or password is invalid.');
    }
    const validPassword = await this.passwords.verify(user.password_hash, parsed.data.password);
    if (!validPassword) {
      const shouldLock = attemptCount >= this.config.LOGIN_RATE_LIMIT_MAX;
      await this.database.query(
        `UPDATE users
            SET failed_login_count = $2,
                locked_until = CASE WHEN $3 THEN now() + ($4 * interval '1 second') ELSE locked_until END
          WHERE id = $1`,
        [user.id, attemptCount, shouldLock, this.config.LOGIN_LOCK_SECONDS],
      );
      await Promise.all([
        this.audit.audit(
          {
            organizationId: user.organization_id,
            actorType: 'system',
            action: 'auth.login_failure',
            resourceType: 'user',
            resourceId: user.id,
            metadata: { locked: shouldLock },
          },
          metadata,
        ),
        this.audit.security(
          {
            organizationId: user.organization_id,
            userId: user.id,
            eventType: shouldLock ? 'account_locked' : 'login_failed',
            severity: shouldLock ? 'high' : 'medium',
            details: { attemptCount },
          },
          metadata,
        ),
      ]);
      throw new AuthError('AUTH_INVALID_CREDENTIALS', 401, 'Email or password is invalid.');
    }
    if (user.status === 'disabled' || user.organization_status !== 'active') {
      throw new AuthError('AUTH_ACCOUNT_DISABLED', 401, 'Authentication account is unavailable.');
    }
    if (user.status === 'locked' || (user.locked_until?.getTime() ?? 0) > Date.now()) {
      throw new AuthError(
        'AUTH_ACCOUNT_LOCKED',
        401,
        'Authentication account is temporarily locked.',
      );
    }
    if (user.status !== 'active') {
      throw new AuthError('AUTH_INVALID_CREDENTIALS', 401, 'Email or password is invalid.');
    }

    const assurance = await this.mfa.verifyLoginFactor(
      user.id,
      parsed.data.mfaCode,
      parsed.data.recoveryCode,
      metadata,
    );
    await this.database.query(
      `UPDATE users
          SET failed_login_count = 0, locked_until = NULL, last_login_at = now()
        WHERE id = $1`,
      [user.id],
    );
    await this.rateLimits.resetAccount(normalizedEmail);
    const mfaAuthenticatedAt = assurance.mfa ? new Date() : null;
    const session = await this.sessions.create(
      user.id,
      metadata,
      undefined,
      undefined,
      undefined,
      mfaAuthenticatedAt,
    );
    const context = await this.permissions.resolve(
      user.id,
      user.organization_id,
      session.sessionId,
      {
        mfaAuthenticatedAt,
        amr: assurance.amr,
        authTime: Math.floor(Date.now() / 1000),
      },
    );
    const accessToken = await this.tokens.sign({
      sub: context.userId,
      org: context.organizationId,
      sid: context.sessionId,
      roles: context.roles,
      permissionsVersion: 1,
      mfa: assurance.mfa,
      amr: assurance.amr,
      authTime: context.authTime,
    });
    await Promise.all([
      this.audit.audit(
        {
          organizationId: user.organization_id,
          actorUserId: user.id,
          actorType: 'user',
          action: 'auth.login_success',
          resourceType: 'session',
          resourceId: session.sessionId,
        },
        metadata,
      ),
      this.audit.security(
        {
          organizationId: user.organization_id,
          userId: user.id,
          eventType: 'login_success',
          severity: 'low',
        },
        metadata,
      ),
    ]);
    if (assurance.amr.includes('recovery_code')) {
      await this.audit.security(
        {
          organizationId: user.organization_id,
          userId: user.id,
          eventType: 'recovery_code_used',
          severity: 'high',
          details: { reEnrollmentRecommended: true },
        },
        metadata,
      );
    }
    return {
      accessToken,
      expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.expiresAt,
      mfa: assurance.mfa,
      user: {
        id: user.id,
        organizationId: user.organization_id,
        email: user.email,
        displayName: user.display_name,
        roles: context.roles,
      },
    };
  }

  public async refresh(
    refreshToken: string | undefined,
    metadata: RequestMetadata,
  ): Promise<AuthTokensResponse> {
    if (!refreshToken) {
      throw new AuthError('AUTH_TOKEN_INVALID', 401, 'Refresh token is invalid.');
    }
    const result = await this.sessions.refresh(refreshToken, metadata);
    return this.refreshResponse(result);
  }

  public async me(context: UserPermissionContext): Promise<Record<string, unknown>> {
    const result = await this.database.query<CurrentUserRow>(
      `SELECT email::text, display_name, status
         FROM users
        WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [context.userId, context.organizationId],
    );
    const user = result.rows[0];
    if (!user) {
      throw new AuthError('AUTH_ACCOUNT_DISABLED', 401, 'Authentication account is unavailable.');
    }
    return {
      id: context.userId,
      organizationId: context.organizationId,
      email: user.email,
      displayName: user.display_name,
      status: user.status,
      roles: context.roles,
      permissions: [...context.permissions].sort(),
      sessionId: context.sessionId,
      mfaAuthenticatedAt: context.mfaAuthenticatedAt,
      amr: context.amr,
      authTime: context.authTime,
    };
  }

  public async listSessions(
    context: UserPermissionContext,
  ): Promise<readonly Record<string, unknown>[]> {
    const result = await this.database.query<{
      id: string;
      user_agent: string | null;
      ip_address: string | null;
      created_at: Date;
      last_used_at: Date | null;
      expires_at: Date;
    }>(
      `SELECT id, user_agent, ip_address::text, created_at, last_used_at, expires_at
         FROM sessions
        WHERE user_id = $1 AND revoked_at IS NULL
        ORDER BY created_at DESC`,
      [context.userId],
    );
    return result.rows.map((session) => ({
      id: session.id,
      userAgent: session.user_agent,
      ipAddress: session.ip_address,
      createdAt: session.created_at,
      lastUsedAt: session.last_used_at,
      expiresAt: session.expires_at,
      current: session.id === context.sessionId,
    }));
  }

  public async logout(context: UserPermissionContext, metadata: RequestMetadata): Promise<void> {
    await this.database.query(
      `UPDATE sessions
          SET revoked_at = COALESCE(revoked_at, now()), revoke_reason = COALESCE(revoke_reason, 'logout')
        WHERE id = $1 AND user_id = $2`,
      [context.sessionId, context.userId],
    );
    await this.recordSessionAction('auth.logout', 'logout', context, context.sessionId, metadata);
  }

  public async logoutAll(context: UserPermissionContext, metadata: RequestMetadata): Promise<void> {
    await this.database.query(
      `UPDATE sessions
          SET revoked_at = COALESCE(revoked_at, now()), revoke_reason = COALESCE(revoke_reason, 'logout_all')
        WHERE user_id = $1 AND revoked_at IS NULL`,
      [context.userId],
    );
    await this.recordSessionAction(
      'auth.logout_all',
      'logout_all',
      context,
      context.userId,
      metadata,
    );
  }

  public async revokeSession(
    context: UserPermissionContext,
    sessionId: string,
    metadata: RequestMetadata,
  ): Promise<void> {
    if (!z.uuid().safeParse(sessionId).success) {
      throw new AuthError('AUTH_TOKEN_INVALID', 400, 'Session identifier is invalid.');
    }
    await this.database.query(
      `UPDATE sessions
          SET revoked_at = COALESCE(revoked_at, now()),
              revoke_reason = COALESCE(revoke_reason, 'user_revoked')
        WHERE id = $1 AND user_id = $2`,
      [sessionId, context.userId],
    );
    await this.recordSessionAction(
      'auth.session_revocation',
      'session_revocation',
      context,
      sessionId,
      metadata,
    );
  }

  public async changePassword(
    context: UserPermissionContext,
    input: unknown,
    metadata: RequestMetadata,
  ): Promise<AuthTokensResponse> {
    const parsed = passwordChangeSchema.safeParse(input);
    if (!parsed.success) {
      throw new AuthError('AUTH_PASSWORD_INVALID', 422, 'Password is invalid.');
    }
    this.passwords.validate(parsed.data.newPassword);
    const current = await this.database.query<{ password_hash: string | null }>(
      'SELECT password_hash FROM users WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL',
      [context.userId, context.organizationId],
    );
    const passwordHash = current.rows[0]?.password_hash;
    if (
      !passwordHash ||
      !(await this.passwords.verify(passwordHash, parsed.data.currentPassword))
    ) {
      throw new AuthError('AUTH_PASSWORD_INVALID', 401, 'Current password is invalid.');
    }
    const newHash = await this.passwords.hash(parsed.data.newPassword);
    const session = await this.database.transaction(async (client) => {
      await client.query(
        `UPDATE users
            SET password_hash = $2, password_changed_at = now(), updated_at = now()
          WHERE id = $1`,
        [context.userId, newHash],
      );
      await client.query(
        `UPDATE sessions
            SET revoked_at = COALESCE(revoked_at, now()),
                revoke_reason = COALESCE(revoke_reason, 'password_change')
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [context.userId],
      );
      return this.sessions.create(context.userId, metadata, client);
    });
    const refreshedContext = await this.permissions.resolve(
      context.userId,
      context.organizationId,
      session.sessionId,
    );
    const accessToken = await this.tokens.sign({
      sub: context.userId,
      org: context.organizationId,
      sid: session.sessionId,
      roles: refreshedContext.roles,
      permissionsVersion: 1,
      mfa: false,
      amr: ['pwd'],
      authTime: Math.floor(Date.now() / 1000),
    });
    await Promise.all([
      this.audit.audit(
        {
          organizationId: context.organizationId,
          actorUserId: context.userId,
          actorType: 'user',
          action: 'auth.password_change',
          resourceType: 'user',
          resourceId: context.userId,
        },
        metadata,
      ),
      this.audit.security(
        {
          organizationId: context.organizationId,
          userId: context.userId,
          eventType: 'password_change',
          severity: 'medium',
        },
        metadata,
      ),
    ]);
    return {
      accessToken,
      expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.expiresAt,
      mfa: false,
      user: {
        id: context.userId,
        organizationId: context.organizationId,
        roles: refreshedContext.roles,
      },
    };
  }

  public requirePermission(context: PermissionContext, permission: string): void {
    if (!context.permissions.has(permission)) {
      throw new AuthError('AUTH_PERMISSION_DENIED', 403, 'Permission denied.');
    }
  }

  private refreshResponse(result: RefreshResult): AuthTokensResponse {
    return {
      accessToken: result.accessToken,
      expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
      refreshToken: result.session.refreshToken,
      refreshExpiresAt: result.session.expiresAt,
      mfa: Boolean(result.session.mfaAuthenticatedAt),
      user: {
        id: result.userId,
        organizationId: result.organizationId,
        roles: result.roles,
      },
    };
  }

  private async recordSessionAction(
    auditAction: string,
    securityEvent: string,
    context: UserPermissionContext,
    resourceId: string,
    metadata: RequestMetadata,
  ): Promise<void> {
    await Promise.all([
      this.audit.audit(
        {
          organizationId: context.organizationId,
          actorUserId: context.userId,
          actorType: 'user',
          action: auditAction,
          resourceType: 'session',
          resourceId,
        },
        metadata,
      ),
      this.audit.security(
        {
          organizationId: context.organizationId,
          userId: context.userId,
          eventType: securityEvent,
          severity: 'low',
        },
        metadata,
      ),
    ]);
  }
}
