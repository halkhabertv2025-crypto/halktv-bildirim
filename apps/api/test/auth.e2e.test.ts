import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import * as OTPAuth from 'otpauth';
import { Client } from 'pg';
import { createClient } from 'redis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PasswordService } from '../src/auth/password.service.js';
import { TokenService } from '../src/auth/token.service.js';
import { bootstrap } from '../src/main.js';
import { createAuthTestConfig } from './auth-test-helpers.js';

const config = createAuthTestConfig();
const database = new Client({ connectionString: config.DATABASE_URL });
const redis = createClient({ url: config.REDIS_URL });
const workspaceDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const password = 'Auth-phase-one-test-42!';
const changedPassword = 'Changed-auth-password-43!';
let app!: NestFastifyApplication;
let organizationId: string;
let secondOrganizationId: string;
let viewerId: string;
let ownerId: string;
let disabledId: string;
let lockedId: string;
let secondOrganizationUserId: string;
let privilegedId: string;
let mfaLifecycleId: string;
let privilegedTotpSecret: string;
let unusedRecoveryCode: string;

interface TokenBody {
  readonly accessToken: string;
  readonly requestId: string;
}

interface ErrorBody {
  readonly error: { readonly code: string };
}

interface SessionBody {
  readonly data: readonly { readonly id: string; readonly current: boolean }[];
}

async function createOrganization(slug: string): Promise<string> {
  const result = await database.query<{ id: string }>(
    'INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id',
    [`Auth test ${slug}`, slug],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('Organization creation failed.');
  return id;
}

async function createRole(orgId: string, slug: string, auditRead: boolean): Promise<string> {
  const result = await database.query<{ id: string }>(
    `INSERT INTO roles (organization_id, name, slug) VALUES ($1, $2, $3) RETURNING id`,
    [orgId, slug, slug],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('Role creation failed.');
  if (auditRead) {
    await database.query(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT $1, id FROM permissions WHERE code = 'audit.read'`,
      [id],
    );
  }
  return id;
}

async function grantPermissions(roleId: string, permissions: readonly string[]): Promise<void> {
  await database.query(
    `INSERT INTO role_permissions (role_id, permission_id)
     SELECT $1, id FROM permissions WHERE code = ANY($2::text[])
     ON CONFLICT DO NOTHING`,
    [roleId, permissions],
  );
}

async function createUser(
  orgId: string,
  roleId: string,
  status: 'active' | 'disabled' | 'locked' = 'active',
): Promise<string> {
  const hash = await new PasswordService(config).hash(password);
  const id = randomUUID();
  await database.query(
    `INSERT INTO users
      (id, organization_id, email, display_name, password_hash, status, locked_until)
     VALUES ($1, $2, $3, 'Auth test user', $4, $5,
       CASE WHEN $5::user_status = 'locked' THEN now() + interval '15 minutes' ELSE NULL END)`,
    [id, orgId, `${id}@example.test`, hash, status],
  );
  await database.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [id, roleId]);
  return id;
}

function email(userId: string): string {
  return `${userId}@example.test`;
}

function cookie(response: {
  headers: Record<string, string | number | string[] | undefined>;
}): string {
  const header = response.headers['set-cookie'];
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string') throw new Error('Refresh cookie is missing.');
  return value.split(';')[0] ?? value;
}

async function login(
  userEmail: string,
  userPassword = password,
  factor: Readonly<{ mfaCode?: string; recoveryCode?: string }> = {},
) {
  // This runtime guard also keeps setup failures from producing a misleading secondary error.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (!app) throw new Error('Application is not initialized.');
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'x-request-id': randomUUID(), 'user-agent': 'auth-e2e' },
    payload: { email: userEmail, password: userPassword, ...factor },
  });
}

function totp(secret: string): string {
  return new OTPAuth.TOTP({
    issuer: 'Halk TV Bildirim',
    label: email(privilegedId),
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret),
  }).generate();
}

beforeAll(async () => {
  await database.connect();
  await redis.connect();
  organizationId = await createOrganization(`auth-${randomUUID()}`);
  secondOrganizationId = await createOrganization(`auth-second-${randomUUID()}`);
  const viewerRole = await createRole(organizationId, `viewer-${randomUUID()}`, false);
  const ownerRole = await createRole(organizationId, `owner-${randomUUID()}`, true);
  const secondRole = await createRole(secondOrganizationId, `viewer-${randomUUID()}`, false);
  const privilegedRole = await createRole(organizationId, `privileged-${randomUUID()}`, false);
  await grantPermissions(privilegedRole, [
    'api_keys.manage',
    'notifications.read',
    'notifications.send',
    'audit.read',
  ]);
  viewerId = await createUser(organizationId, viewerRole);
  mfaLifecycleId = await createUser(organizationId, viewerRole);
  ownerId = await createUser(organizationId, ownerRole);
  disabledId = await createUser(organizationId, viewerRole, 'disabled');
  lockedId = await createUser(organizationId, viewerRole, 'locked');
  secondOrganizationUserId = await createUser(secondOrganizationId, secondRole);
  privilegedId = await createUser(organizationId, privilegedRole);
  app = await bootstrap({ config });
  await app.init();
});

beforeEach(async () => {
  await redis.flushDb();
});

afterAll(async () => {
  // beforeAll can fail before application assignment; cleanup must still release DB/Redis.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (app) await app.close();
  await database.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_immutable');
  await database.query('DELETE FROM audit_logs WHERE organization_id = ANY($1::uuid[])', [
    [organizationId, secondOrganizationId],
  ]);
  await database.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_immutable');
  await database.query('DELETE FROM security_events WHERE organization_id = ANY($1::uuid[])', [
    [organizationId, secondOrganizationId],
  ]);
  await database.query(
    `DELETE FROM security_events
      WHERE user_id IN (
        SELECT id FROM users WHERE organization_id = ANY($1::uuid[])
      )`,
    [[organizationId, secondOrganizationId]],
  );
  await database.query(
    `DELETE FROM security_events
      WHERE organization_id IS NULL AND user_id IS NULL
        AND user_agent IN ('auth-e2e', 'lightMyRequest')`,
  );
  await database.query('DELETE FROM api_keys WHERE organization_id = ANY($1::uuid[])', [
    [organizationId, secondOrganizationId],
  ]);
  await database.query('DELETE FROM ip_allowlist_entries WHERE organization_id = ANY($1::uuid[])', [
    [organizationId, secondOrganizationId],
  ]);
  await database.query(
    'DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE organization_id = ANY($1::uuid[]))',
    [[organizationId, secondOrganizationId]],
  );
  await database.query(
    'DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE organization_id = ANY($1::uuid[]))',
    [[organizationId, secondOrganizationId]],
  );
  await database.query('DELETE FROM roles WHERE organization_id = ANY($1::uuid[])', [
    [organizationId, secondOrganizationId],
  ]);
  await database.query('DELETE FROM users WHERE organization_id = ANY($1::uuid[])', [
    [organizationId, secondOrganizationId],
  ]);
  await database.query('DELETE FROM organizations WHERE id = ANY($1::uuid[])', [
    [organizationId, secondOrganizationId],
  ]);
  await database.end();
  if (redis.isOpen) await redis.quit();
});

describe('Auth Phase 1 API', () => {
  it('uses generic credential errors, lockout counters, and status-specific errors after verification', async () => {
    const wrong = await login(email(viewerId), 'Wrong-auth-password-99!');
    const unknown = await login(`${randomUUID()}@example.test`, 'Wrong-auth-password-99!');
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json<ErrorBody>().error.code).toBe('AUTH_INVALID_CREDENTIALS');
    expect(unknown.json<ErrorBody>().error.code).toBe('AUTH_INVALID_CREDENTIALS');

    await redis.flushDb();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await login(email(viewerId), 'Wrong-auth-password-99!');
    }
    await login(email(viewerId), 'Wrong-auth-password-99!');
    const state = await database.query<{ failed_login_count: number; locked_until: Date | null }>(
      'SELECT failed_login_count, locked_until FROM users WHERE id = $1',
      [viewerId],
    );
    expect(state.rows[0]?.failed_login_count).toBe(5);
    expect(state.rows[0]?.locked_until).toBeInstanceOf(Date);
    await database.query('UPDATE users SET locked_until = NULL WHERE id = $1', [viewerId]);
    await redis.flushDb();
    expect((await login(email(viewerId))).statusCode).toBe(200);
    expect(
      (
        await database.query<{ count: number }>(
          'SELECT failed_login_count AS count FROM users WHERE id = $1',
          [viewerId],
        )
      ).rows[0]?.count,
    ).toBe(0);
    expect((await login(email(disabledId))).json<ErrorBody>().error.code).toBe(
      'AUTH_ACCOUNT_DISABLED',
    );
    expect((await login(email(lockedId))).json<ErrorBody>().error.code).toBe('AUTH_ACCOUNT_LOCKED');
  });

  it('logs in, returns request IDs, protects cookies, and exposes me/session views without hashes', async () => {
    const response = await login(email(ownerId));
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-request-id']).toBe(response.json<TokenBody>().requestId);
    expect(response.headers['set-cookie']).toContain('HttpOnly');
    expect(response.headers['set-cookie']).toContain('SameSite=Strict');
    expect(response.headers['set-cookie']).toContain('Path=/api/v1/auth');
    expect(response.json<Record<string, unknown>>()).not.toHaveProperty('refreshToken');
    const accessToken = response.json<TokenBody>().accessToken;
    const authorization = { authorization: `Bearer ${accessToken}` };
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: authorization }))
        .statusCode,
    ).toBe(200);
    const sessions = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/sessions',
      headers: authorization,
    });
    expect(sessions.json<SessionBody>().data[0]).not.toHaveProperty('refreshTokenHash');
    expect(sessions.json<SessionBody>().data.some((item) => item.current)).toBe(true);
  });

  it('rotates refresh tokens and revokes the family when a rotated token is reused', async () => {
    const first = await login(email(ownerId));
    const firstCookie = cookie(first);
    const rotated = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: firstCookie, origin: 'http://admin.example.test' },
    });
    expect(rotated.statusCode).toBe(200);
    const secondCookie = cookie(rotated);
    const reused = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: firstCookie, origin: 'http://admin.example.test' },
    });
    expect(reused.json<ErrorBody>().error.code).toBe('AUTH_REFRESH_REUSED');
    const familyRevoked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: secondCookie, origin: 'http://admin.example.test' },
    });
    expect(familyRevoked.json<ErrorBody>().error.code).toBe('AUTH_SESSION_REVOKED');
  });

  it('supports idempotent session revocation, logout, and logout-all', async () => {
    const logoutSession = await login(email(ownerId));
    const logoutHeaders = {
      authorization: `Bearer ${logoutSession.json<TokenBody>().accessToken}`,
      origin: 'http://admin.example.test',
    };
    const logout = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: logoutHeaders,
    });
    expect(logout.statusCode).toBe(200);
    expect(logout.headers['set-cookie']).toContain('pulse_refresh=;');
    expect(
      (
        await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: logoutHeaders })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_SESSION_REVOKED');

    const first = await login(email(ownerId));
    const second = await login(email(ownerId));
    const access = first.json<TokenBody>().accessToken;
    const headers = { authorization: `Bearer ${access}`, origin: 'http://admin.example.test' };
    const listed = await app.inject({ method: 'GET', url: '/api/v1/auth/sessions', headers });
    const other = listed.json<SessionBody>().data.find((item) => !item.current);
    if (!other) throw new Error('Expected another session.');
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/v1/auth/sessions/${other.id}`, headers }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/v1/auth/sessions/${other.id}`, headers }))
        .statusCode,
    ).toBe(200);
    const logoutAll = await app.inject({ method: 'POST', url: '/api/v1/auth/logout-all', headers });
    expect(logoutAll.statusCode).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers })).json<ErrorBody>().error
        .code,
    ).toBe('AUTH_SESSION_REVOKED');
    expect(second.statusCode).toBe(200);
  });

  it('changes passwords, rotates the current session, and revokes other sessions', async () => {
    const first = await login(email(viewerId));
    const second = await login(email(viewerId));
    const changed = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password/change',
      headers: {
        authorization: `Bearer ${first.json<TokenBody>().accessToken}`,
        origin: 'http://admin.example.test',
      },
      payload: { currentPassword: password, newPassword: changedPassword },
    });
    expect(changed.statusCode).toBe(200);
    await redis.flushDb();
    expect((await login(email(viewerId), password)).statusCode).toBe(401);
    await redis.flushDb();
    expect((await login(email(viewerId), changedPassword)).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { authorization: `Bearer ${second.json<TokenBody>().accessToken}` },
        })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_SESSION_REVOKED');
  });

  it('enforces RBAC, origin validation, and cross-organization session ownership', async () => {
    const viewer = await login(email(viewerId), changedPassword);
    const owner = await login(email(ownerId));
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/permission-probe',
          headers: { authorization: `Bearer ${viewer.json<TokenBody>().accessToken}` },
        })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_PERMISSION_DENIED');
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/permission-probe',
          headers: { authorization: `Bearer ${owner.json<TokenBody>().accessToken}` },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/logout-all',
          headers: {
            authorization: `Bearer ${owner.json<TokenBody>().accessToken}`,
            origin: 'https://evil.example.test',
          },
        })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_ORIGIN_DENIED');

    const foreign = await login(email(secondOrganizationUserId));
    const foreignSessions = await database.query<{ id: string }>(
      'SELECT id FROM sessions WHERE user_id = $1 AND revoked_at IS NULL',
      [secondOrganizationUserId],
    );
    const foreignId = foreignSessions.rows[0]?.id;
    if (!foreignId) throw new Error('Expected foreign session.');
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${foreignId}`,
      headers: {
        authorization: `Bearer ${owner.json<TokenBody>().accessToken}`,
        origin: 'http://admin.example.test',
      },
    });
    expect(
      (
        await database.query<{ count: string }>(
          'SELECT count(*) AS count FROM sessions WHERE id = $1 AND revoked_at IS NULL',
          [foreignId],
        )
      ).rows[0]?.count,
    ).toBe('1');
    expect(foreign.statusCode).toBe(200);
  });

  it('enrolls TOTP, returns secrets once, rate-limits invalid codes, and enforces privileged MFA', async () => {
    const initial = await login(email(privilegedId));
    const initialToken = initial.json<TokenBody>().accessToken;
    const privilegedWithoutMfa = await app.inject({
      method: 'GET',
      url: '/api/v1/api-keys',
      headers: { authorization: `Bearer ${initialToken}` },
    });
    expect(privilegedWithoutMfa.json<ErrorBody>().error.code).toBe('AUTH_MFA_REQUIRED');

    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: {
        authorization: `Bearer ${initialToken}`,
        origin: 'http://admin.example.test',
      },
      payload: { password },
    });
    expect(setup.statusCode).toBe(200);
    const setupBody = setup.json<{ secret: string; uri: string; methodId: string }>();
    privilegedTotpSecret = setupBody.secret;
    expect(setupBody.uri).toContain('otpauth://totp/');

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/verify',
      headers: {
        authorization: `Bearer ${initialToken}`,
        origin: 'http://admin.example.test',
      },
      payload: { code: 'not-a-valid-code' },
    });
    expect(invalid.json<ErrorBody>().error.code).toBe('AUTH_MFA_INVALID');

    const verified = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/verify',
      headers: {
        authorization: `Bearer ${initialToken}`,
        origin: 'http://admin.example.test',
      },
      payload: { code: totp(privilegedTotpSecret) },
    });
    expect(verified.statusCode).toBe(200);
    const verifiedBody = verified.json<{
      accessToken: string;
      recoveryCodes: string[];
    }>();
    expect(verifiedBody.recoveryCodes).toHaveLength(10);
    unusedRecoveryCode = verifiedBody.recoveryCodes[0] ?? '';

    const stored = await database.query<{
      secret_ciphertext: Buffer;
      code_hash: string;
    }>(
      `SELECT m.secret_ciphertext, c.code_hash
         FROM user_mfa_methods m
         JOIN mfa_recovery_codes c ON c.user_id = m.user_id
        WHERE m.user_id = $1 AND m.revoked_at IS NULL
        LIMIT 1`,
      [privilegedId],
    );
    expect(stored.rows[0]?.secret_ciphertext.toString('utf8')).not.toContain(privilegedTotpSecret);
    expect(stored.rows[0]?.code_hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(stored.rows[0]?.code_hash).not.toContain(unusedRecoveryCode);

    await redis.flushDb();
    expect((await login(email(privilegedId))).json<ErrorBody>().error.code).toBe(
      'AUTH_MFA_REQUIRED',
    );
    await redis.flushDb();
    expect(
      (await login(email(privilegedId), password, { mfaCode: '111111' })).json<ErrorBody>().error
        .code,
    ).toBe('AUTH_MFA_INVALID');
    await redis.flushDb();
    const mfaLogin = await login(email(privilegedId), password, {
      mfaCode: totp(privilegedTotpSecret),
    });
    expect(mfaLogin.statusCode).toBe(200);
    expect(mfaLogin.json<Record<string, unknown>>().mfa).toBe(true);

    await redis.flushDb();
    const recoveryLogin = await login(email(privilegedId), password, {
      recoveryCode: unusedRecoveryCode,
    });
    expect(recoveryLogin.statusCode).toBe(200);
    await redis.flushDb();
    expect(
      (
        await login(email(privilegedId), password, { recoveryCode: unusedRecoveryCode })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_MFA_INVALID');
  });

  it('binds short-lived one-time step-up proofs to action, resource, and session', async () => {
    await redis.flushDb();
    const first = await login(email(privilegedId), password, {
      mfaCode: totp(privilegedTotpSecret),
    });
    const firstToken = first.json<TokenBody>().accessToken;
    const resourceId = randomUUID();
    const stepUp = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/step-up/password',
      headers: {
        authorization: `Bearer ${firstToken}`,
        origin: 'http://admin.example.test',
      },
      payload: { password, action: 'test.protected', resourceId },
    });
    const confirmationToken = stepUp.json<{ confirmationToken: string }>().confirmationToken;
    expect(stepUp.statusCode).toBe(200);
    const protectedHeaders = {
      authorization: `Bearer ${firstToken}`,
      'x-step-up-token': confirmationToken,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/step-up-test/${resourceId}`,
          headers: protectedHeaders,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/step-up-test/${resourceId}`,
          headers: protectedHeaders,
        })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_STEP_UP_REUSED');

    const wrongAction = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/step-up/mfa',
      headers: {
        authorization: `Bearer ${firstToken}`,
        origin: 'http://admin.example.test',
      },
      payload: { code: totp(privilegedTotpSecret), action: 'wrong.action', resourceId },
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/step-up-test/${resourceId}`,
          headers: {
            authorization: `Bearer ${firstToken}`,
            'x-step-up-token': wrongAction.json<{ confirmationToken: string }>().confirmationToken,
          },
        })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_STEP_UP_INVALID');

    await redis.flushDb();
    const second = await login(email(privilegedId), password, {
      mfaCode: totp(privilegedTotpSecret),
    });
    const sessionBound = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/step-up/password',
      headers: {
        authorization: `Bearer ${firstToken}`,
        origin: 'http://admin.example.test',
      },
      payload: { password, action: 'test.protected', resourceId },
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/step-up-test/${resourceId}`,
          headers: {
            authorization: `Bearer ${second.json<TokenBody>().accessToken}`,
            'x-step-up-token': sessionBound.json<{ confirmationToken: string }>().confirmationToken,
          },
        })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_STEP_UP_INVALID');

    const claims = await new TokenService(config).verify(firstToken);
    const expired = await new TokenService(
      createAuthTestConfig({ STEP_UP_TTL_SECONDS: '1' }),
    ).signStepUp({
      userId: claims.sub,
      organizationId: claims.org,
      sessionId: claims.sid,
      action: 'test.protected',
      resourceId,
      oneTime: true,
      authTime: claims.auth_time,
    });
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_100));
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/step-up-test/${resourceId}`,
          headers: {
            authorization: `Bearer ${firstToken}`,
            'x-step-up-token': expired,
          },
        })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_STEP_UP_INVALID');
  });

  it('creates, authenticates, scopes, rotates, revokes, expires, and redacts API keys', async () => {
    await redis.flushDb();
    const loginResponse = await login(email(privilegedId), password, {
      mfaCode: totp(privilegedTotpSecret),
    });
    const accessToken = loginResponse.json<TokenBody>().accessToken;
    const authHeaders = { authorization: `Bearer ${accessToken}` };
    const createProof = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/step-up/password',
      headers: { ...authHeaders, origin: 'http://admin.example.test' },
      payload: { password, action: 'api_keys.create' },
    });
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      headers: {
        ...authHeaders,
        'x-step-up-token': createProof.json<{ confirmationToken: string }>().confirmationToken,
      },
      payload: { name: 'CMS reader', scopes: ['notifications.read'] },
    });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json<{ id: string; secret: string; keyPrefix: string }>();
    expect(createdBody.secret).toMatch(/^hktv_live_[0-9a-f]{6}_/u);
    expect(createdBody.secret.startsWith(`${createdBody.keyPrefix}_`)).toBe(true);
    expect(createdBody).not.toHaveProperty('keyHash');

    const listed = await app.inject({
      method: 'GET',
      url: '/api/v1/api-keys',
      headers: authHeaders,
    });
    expect(JSON.stringify(listed.json())).not.toContain(createdBody.secret);
    expect(JSON.stringify(listed.json())).not.toContain('keyHash');
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/api-key-test/scope-probe',
          headers: { 'x-api-key': createdBody.secret },
        })
      ).json<Record<string, unknown>>().actorType,
    ).toBe('api_key');
    const usage = await database.query<{ last_used_at: Date | null; audit_count: string }>(
      `SELECT k.last_used_at,
              (SELECT count(*) FROM audit_logs a
                WHERE a.actor_api_key_id = k.id AND a.action = 'auth.api_key_used') AS audit_count
         FROM api_keys k WHERE k.id = $1`,
      [createdBody.id],
    );
    expect(usage.rows[0]?.last_used_at).toBeInstanceOf(Date);
    expect(Number(usage.rows[0]?.audit_count)).toBeGreaterThan(0);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/api-key-test/send-probe',
          headers: { authorization: `Bearer ${createdBody.secret}` },
        })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_PERMISSION_DENIED');
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { 'x-api-key': createdBody.secret },
        })
      ).statusCode,
    ).toBe(403);

    const rotateProof = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/step-up/mfa',
      headers: { ...authHeaders, origin: 'http://admin.example.test' },
      payload: {
        code: totp(privilegedTotpSecret),
        action: 'api_keys.rotate',
        resourceId: createdBody.id,
      },
    });
    const rotated = await app.inject({
      method: 'POST',
      url: `/api/v1/api-keys/${createdBody.id}/rotate`,
      headers: {
        ...authHeaders,
        'x-step-up-token': rotateProof.json<{ confirmationToken: string }>().confirmationToken,
      },
    });
    const rotatedSecret = rotated.json<{ secret: string }>().secret;
    expect(rotated.statusCode).toBe(200);
    expect(rotatedSecret).not.toBe(createdBody.secret);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/api-key-test/scope-probe',
          headers: { 'x-api-key': createdBody.secret },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/api-key-test/scope-probe',
          headers: { 'x-api-key': rotatedSecret },
        })
      ).statusCode,
    ).toBe(200);

    await database.query(
      "UPDATE api_keys SET expires_at = now() - interval '1 second' WHERE id = $1",
      [createdBody.id],
    );
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/api-key-test/scope-probe',
          headers: { 'x-api-key': rotatedSecret },
        })
      ).statusCode,
    ).toBe(401);
    await database.query('UPDATE api_keys SET expires_at = NULL WHERE id = $1', [createdBody.id]);
    const revoked = await app.inject({
      method: 'POST',
      url: `/api/v1/api-keys/${createdBody.id}/revoke`,
      headers: authHeaders,
    });
    expect(revoked.statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/api-key-test/scope-probe',
          headers: { 'x-api-key': rotatedSecret },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/api-keys/${createdBody.id}`,
          headers: authHeaders,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/api-keys/${createdBody.id}`,
          headers: authHeaders,
        })
      ).statusCode,
    ).toBe(404);
  });

  it('enforces key and organization CIDR policies for IPv4 and IPv6', async () => {
    await redis.flushDb();
    const loginResponse = await login(email(privilegedId), password, {
      mfaCode: totp(privilegedTotpSecret),
    });
    const accessToken = loginResponse.json<TokenBody>().accessToken;
    const headers = { authorization: `Bearer ${accessToken}` };

    async function createKey(name: string, allowedIps: readonly string[]) {
      const proof = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/step-up/password',
        headers: { ...headers, origin: 'http://admin.example.test' },
        payload: { password, action: 'api_keys.create' },
      });
      return app.inject({
        method: 'POST',
        url: '/api/v1/api-keys',
        headers: {
          ...headers,
          'x-step-up-token': proof.json<{ confirmationToken: string }>().confirmationToken,
        },
        payload: { name, scopes: ['notifications.read'], allowedIps },
      });
    }

    const ipv6 = await createKey('IPv6 key', ['2001:db8::/32']);
    const ipv6Secret = ipv6.json<{ secret: string }>().secret;
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/api-key-test/scope-probe',
          headers: { 'x-api-key': ipv6Secret },
          remoteAddress: '2001:db8::42',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/api-key-test/scope-probe',
          headers: { 'x-api-key': ipv6Secret },
          remoteAddress: '2001:dead::42',
        })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_IP_DENIED');

    const unrestricted = await createKey('Organization policy key', []);
    const unrestrictedSecret = unrestricted.json<{ secret: string }>().secret;
    await database.query(
      `INSERT INTO ip_allowlist_entries
        (organization_id, cidr, applies_to_api, enabled, created_by_user_id)
       VALUES ($1, '192.0.2.0/24', true, true, $2)`,
      [organizationId, privilegedId],
    );
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/api-key-test/scope-probe',
          headers: { 'x-api-key': unrestrictedSecret },
          remoteAddress: '192.0.2.25',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/api-key-test/scope-probe',
          headers: { 'x-api-key': unrestrictedSecret },
          remoteAddress: '198.51.100.25',
        })
      ).json<ErrorBody>().error.code,
    ).toBe('AUTH_IP_DENIED');
    await database.query('DELETE FROM ip_allowlist_entries WHERE organization_id = $1', [
      organizationId,
    ]);
  });

  it('lists and acknowledges organization-scoped security events', async () => {
    await redis.flushDb();
    const loggedIn = await login(email(privilegedId), password, {
      mfaCode: totp(privilegedTotpSecret),
    });
    const headers = { authorization: `Bearer ${loggedIn.json<TokenBody>().accessToken}` };
    const listed = await app.inject({
      method: 'GET',
      url: '/api/v1/security-events?limit=100',
      headers,
    });
    expect(listed.statusCode).toBe(200);
    const event = listed
      .json<{ data: { id: string; acknowledgedAt: string | null }[] }>()
      .data.find((item) => !item.acknowledgedAt);
    if (!event) throw new Error('Expected an unacknowledged security event.');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/security-events/${event.id}/acknowledge`,
          headers,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await database.query<{ acknowledged_by_user_id: string }>(
          'SELECT acknowledged_by_user_id FROM security_events WHERE id = $1',
          [event.id],
        )
      ).rows[0]?.acknowledged_by_user_id,
    ).toBe(privilegedId);
  });

  it('reports MFA status, regenerates recovery codes, invalidates old codes, and disables TOTP', async () => {
    await redis.flushDb();
    const initial = await login(email(mfaLifecycleId));
    const initialToken = initial.json<TokenBody>().accessToken;
    const commonHeaders = {
      authorization: `Bearer ${initialToken}`,
      origin: 'http://admin.example.test',
    };
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: commonHeaders,
      payload: { password },
    });
    const secret = setup.json<{ secret: string }>().secret;
    const methodTotp = new OTPAuth.TOTP({
      issuer: 'Pulse Notification Platform',
      label: email(mfaLifecycleId),
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(secret),
    });
    const verified = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/verify',
      headers: commonHeaders,
      payload: { code: methodTotp.generate() },
    });
    const verifiedBody = verified.json<{ accessToken: string; recoveryCodes: string[] }>();
    const assuredHeaders = {
      authorization: `Bearer ${verifiedBody.accessToken}`,
      origin: 'http://admin.example.test',
    };
    const status = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/mfa/status',
      headers: assuredHeaders,
    });
    expect(status.json<Record<string, unknown>>()).toMatchObject({
      enrolled: true,
      sessionMfaAuthenticated: true,
      recoveryCodesAvailable: 10,
    });
    const oldCode = verifiedBody.recoveryCodes[0];
    const regenerated = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/recovery-codes/regenerate',
      headers: assuredHeaders,
      payload: { password },
    });
    expect(regenerated.json<{ recoveryCodes: string[] }>().recoveryCodes).toHaveLength(10);
    const oldAttempt = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/recovery-code/verify',
      headers: assuredHeaders,
      payload: { code: oldCode },
    });
    expect(oldAttempt.json<ErrorBody>().error.code).toBe('AUTH_MFA_INVALID');
    const disabled = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/disable',
      headers: assuredHeaders,
      payload: { password },
    });
    expect(disabled.statusCode).toBe(200);
    const disabledStatus = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/mfa/status',
      headers: assuredHeaders,
    });
    expect(disabledStatus.json<Record<string, unknown>>()).toMatchObject({
      enrolled: false,
      sessionMfaAuthenticated: false,
      recoveryCodesAvailable: 0,
    });
  });

  it('writes redacted authentication audit and security events', async () => {
    const audit = await database.query<{ count: string }>(
      `SELECT count(*) AS count FROM audit_logs
        WHERE organization_id = $1 AND action LIKE 'auth.%'
          AND metadata::text !~* 'password|token|cookie|private[_ ]?key'`,
      [organizationId],
    );
    const security = await database.query<{ count: string }>(
      `SELECT count(*) AS count FROM security_events
        WHERE organization_id = $1 AND event_type IN
          ('login_success', 'login_failed', 'account_locked', 'refresh_token_reuse',
           'logout_all', 'session_revocation', 'password_change', 'permission_denied')`,
      [organizationId],
    );
    expect(Number(audit.rows[0]?.count)).toBeGreaterThan(0);
    expect(Number(security.rows[0]?.count)).toBeGreaterThan(0);
  });

  it('creates a development administrator through the guarded CLI without printing a password', async () => {
    const cliEmail = `cli-${randomUUID()}@example.test`;
    const command = `pnpm --filter @pulse/api auth:create-user --email ${cliEmail} --display-name "CLI Test" --role owner`;
    const output = execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', command], {
      cwd: workspaceDirectory,
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        DATABASE_URL: config.DATABASE_URL,
        REDIS_URL: config.REDIS_URL,
        PUSH_PROVIDER_MODE: 'mock',
        SUBSCRIPTION_ENCRYPTION_KEY: config.SUBSCRIPTION_ENCRYPTION_KEY,
        NOTIFICATION_EVENT_HMAC_SECRET: config.NOTIFICATION_EVENT_HMAC_SECRET,
        JWT_ISSUER: config.JWT_ISSUER,
        JWT_AUDIENCE: config.JWT_AUDIENCE,
        JWT_KEY_ID: config.JWT_KEY_ID,
        JWT_PRIVATE_KEY: config.JWT_PRIVATE_KEY,
        JWT_PUBLIC_KEY: config.JWT_PUBLIC_KEY,
        REFRESH_TOKEN_HMAC_SECRET: config.REFRESH_TOKEN_HMAC_SECRET,
        PASSWORD_PEPPER: config.PASSWORD_PEPPER,
        MFA_ENCRYPTION_KEY: config.MFA_ENCRYPTION_KEY,
        MFA_RECOVERY_HMAC_SECRET: config.MFA_RECOVERY_HMAC_SECRET,
        MFA_RATE_LIMIT_MAX: String(config.MFA_RATE_LIMIT_MAX),
        MFA_RATE_LIMIT_WINDOW_SECONDS: String(config.MFA_RATE_LIMIT_WINDOW_SECONDS),
        MFA_TOTP_WINDOW: String(config.MFA_TOTP_WINDOW),
        STEP_UP_TTL_SECONDS: String(config.STEP_UP_TTL_SECONDS),
        API_KEY_HMAC_SECRET: config.API_KEY_HMAC_SECRET,
        API_KEY_LAST_USED_THROTTLE_SECONDS: String(config.API_KEY_LAST_USED_THROTTLE_SECONDS),
        TRUSTED_PROXY_CIDRS: config.TRUSTED_PROXY_CIDRS.join(','),
        ALLOWED_ADMIN_ORIGINS: config.ALLOWED_ADMIN_ORIGINS.join(','),
        AUTH_CREATE_USER_PASSWORD: 'CLI-unique-password-44!',
      },
    });
    expect(output).toContain(cliEmail);
    expect(output).not.toContain('CLI-unique-password-44!');
    const created = await database.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1::citext AND deleted_at IS NULL',
      [cliEmail],
    );
    const id = created.rows[0]?.id;
    expect(id).toBeDefined();
    await database.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_immutable');
    await database.query('DELETE FROM audit_logs WHERE resource_id = $1', [id]);
    await database.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_immutable');
    await database.query('DELETE FROM security_events WHERE user_id = $1', [id]);
    await database.query('DELETE FROM user_roles WHERE user_id = $1', [id]);
    await database.query('DELETE FROM users WHERE id = $1', [id]);
  }, 30_000);
});
