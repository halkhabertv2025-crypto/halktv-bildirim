import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { ApiKeyService } from './api-key.service.js';
import { AuditService } from './audit.service.js';
import {
  MFA_REQUIRED,
  PUBLIC_ROUTE,
  REQUIRED_ANY_PERMISSION,
  REQUIRED_PERMISSIONS,
  STEP_UP_REQUIRED,
  type StepUpRequirement,
} from './auth.decorators.js';
import { DatabaseService } from './database.service.js';
import { PermissionService } from './permission.service.js';
import { RateLimitService } from './rate-limit.service.js';
import { TokenService } from './token.service.js';
import { APP_CONFIG, AuthError, type AuthConfig, type RequestMetadata } from './auth.types.js';

export function requestMetadata(request: FastifyRequest): RequestMetadata {
  const userAgent = request.headers['user-agent'];
  return {
    requestId: request.id,
    ipAddress: request.ip || null,
    userAgent: typeof userAgent === 'string' ? userAgent : null,
  };
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  public constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly permissions: PermissionService,
    private readonly apiKeys: ApiKeyService,
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const authorization = request.headers.authorization;
    const xApiKey = request.headers['x-api-key'];
    const bearer = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length)
      : undefined;
    const headerApiKey = typeof xApiKey === 'string' ? xApiKey : undefined;
    const bearerIsApiKey = bearer?.startsWith('hktv_live_') === true;
    if (headerApiKey && bearer) {
      throw new AuthError('AUTH_TOKEN_INVALID', 401, 'Access token is invalid.');
    }
    const apiKey = headerApiKey ?? (bearerIsApiKey ? bearer : undefined);
    if (apiKey) {
      const pathname = request.url.split('?')[0] ?? request.url;
      if (pathname.startsWith('/api/v1/auth')) {
        throw new AuthError(
          'AUTH_PERMISSION_DENIED',
          403,
          'API keys cannot access account endpoints.',
        );
      }
      request.auth = await this.apiKeys.authenticate(apiKey, requestMetadata(request));
      return true;
    }
    if (!bearer) {
      throw new AuthError('AUTH_TOKEN_INVALID', 401, 'Access token is invalid.');
    }
    const claims = await this.tokens.verify(bearer);
    const authenticated = await this.permissions.authenticateSession(
      claims.sid,
      claims.sub,
      claims.org,
      this.config.REFRESH_TOKEN_IDLE_TTL_SECONDS,
    );
    request.auth = {
      ...authenticated,
      mfaAuthenticatedAt: claims.mfa ? authenticated.mfaAuthenticatedAt : null,
      amr: claims.mfa ? claims.amr : ['pwd'],
      authTime: claims.auth_time,
    };
    return true;
  }
}

@Injectable()
export class PermissionsGuard implements CanActivate {
  public constructor(
    private readonly reflector: Reflector,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const required =
      this.reflector.getAllAndOverride<readonly string[] | undefined>(REQUIRED_PERMISSIONS, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const requiredAny =
      this.reflector.getAllAndOverride<readonly string[] | undefined>(REQUIRED_ANY_PERMISSION, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    if (required.length === 0 && requiredAny.length === 0) {
      return true;
    }
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if (!request.auth) {
      throw new AuthError('AUTH_TOKEN_INVALID', 401, 'Access token is invalid.');
    }
    if (
      !this.permissions.hasAll(request.auth, required) ||
      (requiredAny.length > 0 &&
        !requiredAny.some((permission) => request.auth?.permissions.has(permission)))
    ) {
      const missing = [
        ...required.filter((permission) => !request.auth?.permissions.has(permission)),
        ...(requiredAny.length > 0 &&
        !requiredAny.some((permission) => request.auth?.permissions.has(permission))
          ? requiredAny
          : []),
      ];
      await this.audit.permissionDenied(request.auth, missing, requestMetadata(request));
      throw new AuthError('AUTH_PERMISSION_DENIED', 403, 'Permission denied.');
    }
    return true;
  }
}

@Injectable()
export class MfaGuard implements CanActivate {
  public constructor(
    private readonly reflector: Reflector,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const explicit = this.reflector.getAllAndOverride<boolean | undefined>(MFA_REQUIRED, [
      context.getHandler(),
      context.getClass(),
    ]);
    const requiredPermissions =
      this.reflector.getAllAndOverride<readonly string[] | undefined>(REQUIRED_PERMISSIONS, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const actor = request.auth;
    if (!actor || actor.actorType === 'api_key') {
      if (explicit && actor?.actorType === 'api_key') {
        throw new AuthError(
          'AUTH_MFA_REQUIRED',
          403,
          'Interactive MFA authentication is required.',
        );
      }
      return true;
    }
    const privileged = requiredPermissions.some((permission) =>
      this.permissions.requiresMfa({ ...actor, permissions: new Set([permission]) }),
    );
    if (!explicit && !privileged) return true;
    if (actor.mfaAuthenticatedAt) return true;
    await Promise.all([
      this.audit.audit(
        {
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorType: 'user',
          action: 'auth.privileged_operation_rejected',
          resourceType: 'mfa',
        },
        requestMetadata(request),
      ),
      this.audit.security(
        {
          organizationId: actor.organizationId,
          userId: actor.userId,
          eventType: 'privileged_operation_rejected_missing_mfa',
          severity: 'high',
        },
        requestMetadata(request),
      ),
    ]);
    throw new AuthError('AUTH_MFA_REQUIRED', 403, 'MFA authentication is required.');
  }
}

@Injectable()
export class StepUpGuard implements CanActivate {
  public constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly rateLimits: RateLimitService,
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const requirement = this.reflector.getAllAndOverride<StepUpRequirement | undefined>(
      STEP_UP_REQUIRED,
      [context.getHandler(), context.getClass()],
    );
    if (!requirement) return true;
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const actor = request.auth;
    if (actor?.actorType !== 'user') {
      throw new AuthError('AUTH_STEP_UP_REQUIRED', 403, 'Step-up authentication is required.');
    }
    try {
      const raw = request.headers['x-step-up-token'];
      if (typeof raw !== 'string') {
        throw new AuthError('AUTH_STEP_UP_REQUIRED', 403, 'Step-up authentication is required.');
      }
      const claims = await this.tokens.verifyStepUp(raw);
      if (
        claims.sub !== actor.userId ||
        claims.org !== actor.organizationId ||
        claims.sid !== actor.sessionId ||
        claims.action !== requirement.action ||
        claims.oneTime !== requirement.oneTime
      ) {
        throw new AuthError('AUTH_STEP_UP_INVALID', 403, 'Step-up token binding is invalid.');
      }
      const params = request.params as Readonly<Record<string, unknown>> | undefined;
      const routeResourceId = typeof params?.id === 'string' ? params.id : undefined;
      if (claims.resourceId !== routeResourceId) {
        throw new AuthError('AUTH_STEP_UP_INVALID', 403, 'Step-up token binding is invalid.');
      }
      const body = request.body as Readonly<Record<string, unknown>> | undefined;
      if (
        claims.recipientCount !== undefined &&
        body?.recipientCount !== claims.recipientCount &&
        body?.expectedRecipientCount !== claims.recipientCount
      ) {
        throw new AuthError('AUTH_STEP_UP_INVALID', 403, 'Step-up token binding is invalid.');
      }
      if (
        claims.notificationVersion !== undefined &&
        body?.notificationVersion !== claims.notificationVersion
      ) {
        throw new AuthError('AUTH_STEP_UP_INVALID', 403, 'Step-up token binding is invalid.');
      }
      const user = await this.database.query<{ password_changed_at: Date | null }>(
        'SELECT password_changed_at FROM users WHERE id = $1 AND organization_id = $2',
        [actor.userId, actor.organizationId],
      );
      const passwordChangedAt = user.rows[0]?.password_changed_at;
      if (!user.rows[0] || (passwordChangedAt && passwordChangedAt.getTime() / 1000 > claims.iat)) {
        throw new AuthError('AUTH_STEP_UP_INVALID', 403, 'Step-up token is invalid.');
      }
      if (
        requirement.oneTime &&
        !(await this.rateLimits.consumeStepUp(
          claims.jti,
          claims.exp - Math.floor(Date.now() / 1000),
        ))
      ) {
        throw new AuthError('AUTH_STEP_UP_REUSED', 403, 'Step-up token was already used.');
      }
      return true;
    } catch (error: unknown) {
      await this.audit.security(
        {
          organizationId: actor.organizationId,
          userId: actor.userId,
          eventType: 'step_up_failure',
          severity: 'medium',
          details: { action: requirement.action },
        },
        requestMetadata(request),
      );
      if (error instanceof AuthError) throw error;
      throw new AuthError('AUTH_STEP_UP_INVALID', 403, 'Step-up token is invalid.');
    }
  }
}

@Injectable()
export class OriginGuard implements CanActivate {
  private readonly protectedRoutes = new Set([
    'POST /api/v1/auth/refresh',
    'POST /api/v1/auth/logout',
    'POST /api/v1/auth/logout-all',
    'POST /api/v1/auth/password/change',
  ]);

  public constructor(@Inject(APP_CONFIG) private readonly config: AuthConfig) {}

  public canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const pathname = request.url.split('?')[0] ?? request.url;
    const route = `${request.method} ${pathname}`;
    const protectsSessionDelete =
      request.method === 'DELETE' && pathname.startsWith('/api/v1/auth/sessions/');
    const protectsAuthMutation =
      request.method === 'POST' &&
      (pathname.startsWith('/api/v1/auth/mfa/') || pathname.startsWith('/api/v1/auth/step-up/'));
    if (!this.protectedRoutes.has(route) && !protectsSessionDelete && !protectsAuthMutation) {
      return true;
    }
    const origin = request.headers.origin;
    if (!origin && this.config.NODE_ENV !== 'production') {
      return true;
    }
    if (typeof origin !== 'string' || !this.config.ALLOWED_ADMIN_ORIGINS.includes(origin)) {
      throw new AuthError('AUTH_ORIGIN_DENIED', 403, 'Request origin is not allowed.');
    }
    return true;
  }
}
