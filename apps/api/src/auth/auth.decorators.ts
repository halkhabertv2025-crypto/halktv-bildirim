import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { AuthError, type PermissionContext, type UserPermissionContext } from './auth.types.js';

export const PUBLIC_ROUTE = 'auth:public';
export const REQUIRED_PERMISSIONS = 'auth:required-permissions';
export const REQUIRED_ANY_PERMISSION = 'auth:required-any-permission';
export const MFA_REQUIRED = 'auth:mfa-required';
export const STEP_UP_REQUIRED = 'auth:step-up-required';

export interface StepUpRequirement {
  readonly action: string;
  readonly oneTime: boolean;
}

export const Public = () => SetMetadata(PUBLIC_ROUTE, true);
export const RequirePermissions = (...permissions: readonly string[]) =>
  SetMetadata(REQUIRED_PERMISSIONS, permissions);
export const RequireAnyPermission = (...permissions: readonly string[]) =>
  SetMetadata(REQUIRED_ANY_PERMISSION, permissions);
export const RequireMfa = () => SetMetadata(MFA_REQUIRED, true);
export const RequireStepUp = (action: string, oneTime = true) =>
  SetMetadata(STEP_UP_REQUIRED, { action, oneTime } satisfies StepUpRequirement);

export const CurrentActor = createParamDecorator(
  (_data: unknown, context: ExecutionContext): PermissionContext => {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if (!request.auth) {
      throw new Error('Authenticated request context is missing.');
    }
    return request.auth;
  },
);

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): UserPermissionContext => {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if (request.auth?.actorType !== 'user') {
      throw new AuthError(
        'AUTH_PERMISSION_DENIED',
        403,
        'Interactive user authentication required.',
      );
    }
    return request.auth;
  },
);
