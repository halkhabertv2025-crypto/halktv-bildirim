import { createHash, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TokenService } from '../src/auth/token.service.js';
import { bootstrap } from '../src/main.js';
import { createAuthTestConfig } from './auth-test-helpers.js';

const config = createAuthTestConfig();
const pool = new Pool({ connectionString: config.DATABASE_URL });
const tokens = new TokenService(config);
const organizationId = randomUUID();
const otherOrganizationId = randomUUID();
const managerId = randomUUID();
const viewerId = randomUUID();
const otherUserId = randomUUID();
const managerSessionId = randomUUID();
const viewerSessionId = randomUUID();
let app!: NestFastifyApplication;
let managerToken = '';
let viewerToken = '';

async function identity(
  userId: string,
  sessionId: string,
  roleName: string,
  permissions: readonly string[],
) {
  const roleId = randomUUID();
  const roleSlug = `admin-panel-${roleName}-${roleId}`;
  await pool.query('INSERT INTO roles(id,organization_id,name,slug) VALUES($1,$2,$3,$4)', [
    roleId,
    organizationId,
    roleName,
    roleSlug,
  ]);
  if (permissions.length)
    await pool.query(
      `INSERT INTO role_permissions(role_id,permission_id)
       SELECT $1,id FROM permissions WHERE code=ANY($2::text[])`,
      [roleId, permissions],
    );
  await pool.query(
    `INSERT INTO users(id,organization_id,email,display_name,status,email_verified_at)
     VALUES($1,$2,$3,$4,'active',now())`,
    [userId, organizationId, `${userId}@example.test`, roleName],
  );
  await pool.query('INSERT INTO user_roles(user_id,role_id) VALUES($1,$2)', [userId, roleId]);
  await pool.query(
    `INSERT INTO sessions
      (id,user_id,refresh_token_hash,family_id,expires_at,last_used_at,mfa_authenticated_at)
     VALUES($1,$2,$3,$4,now()+interval '1 hour',now(),now())`,
    [
      sessionId,
      userId,
      createHash('sha256').update(`admin:${sessionId}`).digest('hex'),
      randomUUID(),
    ],
  );
  return tokens.sign({
    sub: userId,
    org: organizationId,
    sid: sessionId,
    roles: [roleSlug],
    permissionsVersion: 1,
    mfa: true,
    amr: ['pwd', 'otp'],
  });
}

beforeAll(async () => {
  await pool.query(
    `INSERT INTO organizations(id,name,slug,status) VALUES
      ($1,'Admin Panel Test',$2,'active'),($3,'Admin Panel Other',$4,'active')`,
    [
      organizationId,
      `admin-panel-${organizationId}`,
      otherOrganizationId,
      `admin-panel-other-${otherOrganizationId}`,
    ],
  );
  await pool.query(
    `INSERT INTO organization_settings(organization_id) VALUES($1),($2)
     ON CONFLICT(organization_id) DO NOTHING`,
    [organizationId, otherOrganizationId],
  );
  managerToken = await identity(managerId, managerSessionId, 'manager', [
    'notifications.read',
    'devices.read',
    'segments.read',
    'segments.manage',
    'analytics.read',
    'audit.read',
  ]);
  viewerToken = await identity(viewerId, viewerSessionId, 'viewer', []);
  await pool.query(
    `INSERT INTO users(id,organization_id,email,display_name,status,email_verified_at)
     VALUES($1,$2,$3,'Other user','active',now())`,
    [otherUserId, otherOrganizationId, `${otherUserId}@example.test`],
  );
  await pool.query(
    `INSERT INTO notifications
      (organization_id,title,body,status,priority,created_by_user_id)
     VALUES($1,'Visible notification','Visible body','draft','normal',$2),
           ($3,'Other organization','Must remain isolated','draft','normal',$4)`,
    [organizationId, managerId, otherOrganizationId, otherUserId],
  );
  app = await bootstrap({ config });
  await app.init();
});

afterAll(async () => {
  // App assignment is guarded because setup can fail before Nest initialization.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (app) await app.close();
  await pool.query('DELETE FROM outbox_events WHERE organization_id=ANY($1::uuid[])', [
    [organizationId, otherOrganizationId],
  ]);
  await pool.query('DELETE FROM security_events WHERE organization_id=ANY($1::uuid[])', [
    [organizationId, otherOrganizationId],
  ]);
  const cleanupClient = await pool.connect();
  try {
    await cleanupClient.query('BEGIN');
    await cleanupClient.query("SET LOCAL session_replication_role = 'replica'");
    await cleanupClient.query('DELETE FROM audit_logs WHERE organization_id=ANY($1::uuid[])', [
      [organizationId, otherOrganizationId],
    ]);
    await cleanupClient.query('COMMIT');
  } catch (error: unknown) {
    await cleanupClient.query('ROLLBACK');
    throw error;
  } finally {
    cleanupClient.release();
  }
  await pool.query('DELETE FROM notifications WHERE organization_id=ANY($1::uuid[])', [
    [organizationId, otherOrganizationId],
  ]);
  await pool.query('DELETE FROM segments WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM topics WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM sessions WHERE user_id=ANY($1::uuid[])', [[managerId, viewerId]]);
  await pool.query('DELETE FROM user_roles WHERE user_id=ANY($1::uuid[])', [[managerId, viewerId]]);
  await pool.query('DELETE FROM roles WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM users WHERE organization_id=$1', [organizationId]);
  await pool.query('DELETE FROM users WHERE organization_id=$1', [otherOrganizationId]);
  await pool.query('DELETE FROM organizations WHERE id=ANY($1::uuid[])', [
    [organizationId, otherOrganizationId],
  ]);
  await pool.end();
});

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('Admin Panel minimal API integration', () => {
  it('returns an organization-isolated dashboard and denies unauthorized identities', async () => {
    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/dashboard',
      headers: auth(viewerToken),
    });
    expect(denied.statusCode).toBe(403);

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/dashboard',
      headers: auth(managerToken),
    });
    expect(response.statusCode).toBe(200);
    const payload = response.json<{ recentNotifications: readonly { title: string }[] }>();
    expect(payload.recentNotifications.map((row) => row.title)).toContain('Visible notification');
    expect(payload.recentNotifications.map((row) => row.title)).not.toContain('Other organization');
  });

  it('creates an organization-owned topic and writes an audit record', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/topics',
      headers: auth(managerToken),
      payload: {
        name: 'E2E Technology',
        slug: `technology-${randomUUID()}`,
        description: 'Fake integration topic',
        isPublic: true,
      },
    });
    expect(response.statusCode).toBe(201);
    const id = response.json<{ id: string }>().id;
    const rows = await pool.query(
      `SELECT t.organization_id,a.action
       FROM topics t JOIN audit_logs a ON a.resource_id=t.id
       WHERE t.id=$1`,
      [id],
    );
    expect(rows.rows[0]).toMatchObject({
      organization_id: organizationId,
      action: 'topic.created',
    });
  });

  it('accepts only the documented segment DSL and protects optimistic updates', async () => {
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/v1/segments',
      headers: auth(managerToken),
      payload: {
        name: 'Raw SQL',
        slug: 'raw-sql',
        ruleTree: {
          version: 1,
          operator: 'and',
          rules: [{ field: 'sql', operator: 'raw', value: '1=1' }],
        },
      },
    });
    expect(invalid.statusCode).toBe(422);

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/segments',
      headers: auth(managerToken),
      payload: {
        name: 'Web readers',
        slug: `web-readers-${randomUUID()}`,
        isDynamic: true,
        ruleTree: {
          version: 1,
          operator: 'and',
          rules: [{ field: 'platform', operator: 'in', value: ['web'] }],
        },
      },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json<{ id: string }>().id;
    const conflict = await app.inject({
      method: 'PATCH',
      url: `/api/v1/segments/${id}`,
      headers: { ...auth(managerToken), 'if-match': '"version-999"' },
      payload: {
        name: 'Web readers',
        slug: `web-readers-${randomUUID()}`,
        isDynamic: true,
        ruleTree: {
          version: 1,
          operator: 'and',
          rules: [{ field: 'platform', operator: 'in', value: ['web'] }],
        },
      },
    });
    expect(conflict.statusCode).toBe(409);
  });
});
