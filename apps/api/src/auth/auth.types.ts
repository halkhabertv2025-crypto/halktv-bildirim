import type { AppConfig } from '@pulse/config';

export const APP_CONFIG = Symbol('APP_CONFIG');

export type AuthErrorCode =
  | 'AUTH_INVALID_CREDENTIALS'
  | 'AUTH_ACCOUNT_LOCKED'
  | 'AUTH_ACCOUNT_DISABLED'
  | 'AUTH_TOKEN_EXPIRED'
  | 'AUTH_TOKEN_INVALID'
  | 'AUTH_SESSION_REVOKED'
  | 'AUTH_REFRESH_REUSED'
  | 'AUTH_PERMISSION_DENIED'
  | 'AUTH_PASSWORD_INVALID'
  | 'AUTH_ORIGIN_DENIED'
  | 'AUTH_MFA_REQUIRED'
  | 'AUTH_MFA_INVALID'
  | 'AUTH_MFA_NOT_ENROLLED'
  | 'AUTH_STEP_UP_REQUIRED'
  | 'AUTH_STEP_UP_INVALID'
  | 'AUTH_STEP_UP_REUSED'
  | 'AUTH_API_KEY_INVALID'
  | 'AUTH_API_KEY_SCOPE_DENIED'
  | 'AUTH_IP_DENIED'
  | 'RATE_LIMITED';

export class AuthError extends Error {
  public constructor(
    public readonly code: AuthErrorCode,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface RequestMetadata {
  readonly requestId: string;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
}

interface BasePermissionContext {
  readonly actorType: 'user' | 'api_key';
  readonly organizationId: string;
  readonly roles: readonly string[];
  readonly permissions: ReadonlySet<string>;
}

export interface UserPermissionContext extends BasePermissionContext {
  readonly actorType: 'user';
  readonly userId: string;
  readonly sessionId: string;
  readonly mfaAuthenticatedAt: Date | null;
  readonly amr: readonly string[];
  readonly authTime: number;
}

export interface ApiKeyPermissionContext extends BasePermissionContext {
  readonly actorType: 'api_key';
  readonly apiKeyId: string;
  readonly keyPrefix: string;
  readonly userId: null;
  readonly sessionId: null;
}

export type PermissionContext = UserPermissionContext | ApiKeyPermissionContext;

export interface AccessTokenClaims {
  readonly sub: string;
  readonly org: string;
  readonly sid: string;
  readonly roles: readonly string[];
  readonly permissionsVersion: number;
  readonly amr: readonly string[];
  readonly mfa: boolean;
  readonly auth_time: number;
  readonly jti: string;
}

export interface StepUpClaims {
  readonly sub: string;
  readonly org: string;
  readonly sid: string;
  readonly action: string;
  readonly resourceId?: string;
  readonly recipientCount?: number;
  readonly notificationVersion?: number;
  readonly oneTime: boolean;
  readonly auth_time: number;
  readonly jti: string;
  readonly iat: number;
  readonly exp: number;
}

export interface IssuedSession {
  readonly sessionId: string;
  readonly familyId: string;
  readonly refreshToken: string;
  readonly expiresAt: Date;
  readonly mfaAuthenticatedAt: Date | null;
}

export type AuthConfig = AppConfig;

declare module 'fastify' {
  interface FastifyRequest {
    auth?: PermissionContext;
  }
}
