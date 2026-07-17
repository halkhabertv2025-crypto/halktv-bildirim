import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../src/auth/audit.service.js';
import { OriginGuard, PermissionsGuard } from '../src/auth/auth.guards.js';
import type { PermissionContext } from '../src/auth/auth.types.js';
import type { PermissionService } from '../src/auth/permission.service.js';
import { createAuthTestConfig } from './auth-test-helpers.js';

function executionContext(request: Partial<FastifyRequest>): ExecutionContext {
  return {
    getHandler: () => executionContext,
    getClass: () => PermissionsGuard,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function permissionContext(permissions: readonly string[]): PermissionContext {
  return {
    actorType: 'user',
    userId: crypto.randomUUID(),
    organizationId: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    roles: ['viewer'],
    permissions: new Set(permissions),
    mfaAuthenticatedAt: null,
    amr: ['pwd'],
    authTime: Math.floor(Date.now() / 1000),
  };
}

describe('Auth authorization guards', () => {
  it('allows complete permissions and audits a denied permission', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(['audit.read']),
    } as unknown as Reflector;
    const permissions = {
      hasAll: (context: PermissionContext, required: readonly string[]) =>
        required.every((permission) => context.permissions.has(permission)),
    } as PermissionService;
    const permissionDenied = vi.fn().mockResolvedValue(undefined);
    const audit = { permissionDenied } as unknown as AuditService;
    const guard = new PermissionsGuard(reflector, permissions, audit);
    const allowed = permissionContext(['audit.read']);
    const denied = permissionContext([]);

    await expect(
      guard.canActivate(
        executionContext({ id: crypto.randomUUID(), headers: {}, ip: '127.0.0.1', auth: allowed }),
      ),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(
        executionContext({ id: crypto.randomUUID(), headers: {}, ip: '127.0.0.1', auth: denied }),
      ),
    ).rejects.toMatchObject({ code: 'AUTH_PERMISSION_DENIED' });
    expect(permissionDenied).toHaveBeenCalledOnce();
  });

  it('enforces the origin allowlist and rejects a missing production origin', () => {
    const development = new OriginGuard(createAuthTestConfig());
    expect(
      development.canActivate(
        executionContext({
          method: 'POST',
          url: '/api/v1/auth/refresh',
          headers: { origin: 'http://admin.example.test' },
        }),
      ),
    ).toBe(true);
    expect(() =>
      development.canActivate(
        executionContext({
          method: 'DELETE',
          url: '/api/v1/auth/sessions/example',
          headers: { origin: 'https://attacker.example.test' },
        }),
      ),
    ).toThrow(expect.objectContaining({ code: 'AUTH_ORIGIN_DENIED' }));

    const production = new OriginGuard(
      createAuthTestConfig({
        NODE_ENV: 'production',
        AUTH_SECURE_COOKIE: 'true',
        PUSH_PROVIDER_MODE: 'real',
        FIREBASE_PROJECT_ID: 'test-project',
        FIREBASE_CREDENTIALS_REFERENCE: 'file:C:/test/firebase.json',
        VAPID_SUBJECT: 'mailto:ops@example.test',
        VAPID_PUBLIC_KEY: 'test-public-key',
        VAPID_PRIVATE_KEY_REFERENCE: 'file:C:/test/vapid.key',
      }),
    );
    expect(() =>
      production.canActivate(
        executionContext({ method: 'POST', url: '/api/v1/auth/logout', headers: {} }),
      ),
    ).toThrow(expect.objectContaining({ code: 'AUTH_ORIGIN_DENIED' }));
  });
});
